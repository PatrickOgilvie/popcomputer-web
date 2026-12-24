# Upgrading to @popcomputer/web 1.27.5

This guide takes an application on any release before 1.0.0, or on the
`honertia` package it was renamed from, to 1.27.5.

1.1.0, 1.2.0, 1.2.2, 1.2.3, 1.2.4 and 1.3.0 change nothing that an application
written for 1.0.0 needs to change, and the `1.0.0-next` pre-releases were never
published to npm. 1.4.0 asks each route binding to say who may load its
record, which a lint rule reports, and 1.4.1 and 1.4.2 change nothing more.
1.5.0 fixes what a security audit of 1.4.2 found, and asks a few applications
to change something, which [From 1.4 to 1.5](#from-14-to-15) lists. 1.6.0
fixes what a second audit found in 1.5.0's changes and adds lint rules, which
[From 1.5 to 1.6](#from-15-to-16) lists. 1.7.0 fixes four security issues in
the state the framework keeps between requests and adds
`@popcomputer/web/fuzz`, which [From 1.6 to 1.7](#from-16-to-17) lists.
1.8.0 adds `@popcomputer/web/vite` and widens two lint rules to a page's
components, which [From 1.7 to 1.8](#from-17-to-18) lists, and 1.8.1 changes
nothing more. 1.9.0 counts an IPv6 client's sign-ins by its network, which
[From 1.8 to 1.9](#from-18-to-19) lists. 1.10.0 adds `stepsOf` to
`@popcomputer/web/fuzz`, which [From 1.9 to 1.10](#from-19-to-110) lists.
1.11.0, never published to npm but carried by 1.12.0, rebuilds how a
request and a job get their services and refuses
a job that needs a request, which [From 1.10 to 1.11](#from-110-to-111)
lists, 1.12.0 keeps each route's facts as data and checks where a
failure sends the visitor, which [From 1.11 to 1.12](#from-111-to-112)
lists, 1.12.1 answers a JSON client's sign-out with a 204, which the
same section notes, 1.13.0 adds fuzzing over sessions and
`popweb-mutate`, which [From 1.12 to 1.13](#from-112-to-113) lists,
1.13.1 reads a request's body to its end before answering and types the
bindings a test passes, which the same section notes, 1.13.2 needs
Better Auth 1.7.16, with its security fixes, which the same section notes
with the rows to check after it, 1.14.0 fixes two security bugs, one of
which can need a change, which [From 1.13 to 1.14](#from-113-to-114) lists,
1.15.0 fixes three more and makes mistakes that went unnoticed fail where
they are made, which [From 1.14 to 1.15](#from-114-to-115) lists, 1.16.0
gives a fuzz property on D1 one database for its cases and has the lint
rules fail a loosening nobody acknowledged, which
[From 1.15 to 1.16](#from-115-to-116) lists, 1.17.0 makes test runs
faster by default, reusing a finished test's D1 database and scoring
`popweb-mutate` on the lines tests reach, which
[From 1.16 to 1.17](#from-116-to-117) lists, 1.18.0 extends `testD1`
reuse to migration-seeded tables, drops only triggers that can fire during
resets, adds `empty(then)` for one-round-trip fuzz seeding, and ships
`popweb-fence gate`, which [From 1.17 to 1.18](#from-117-to-118) lists, and
1.19.0 adds host-bound secret and outbound host declarations (`secret({ hosts })`,
`outbound: { hosts }`), `web.toJson()`, declared mail and AI tasks, persisted
workflows, and named schedules, and corrects the password sign-up
`docs/auth.md` shows, which [From 1.18 to 1.19](#from-118-to-119)
lists, and 1.20.0 adds optional `POPCOMPUTER_OBSERVER.requestCompleted` and
`observeForeignRecord` hooks, route `sensitive?: boolean`, and
`AuthRateLimitError.limitedBy` without breaking changes, which
[From 1.19 to 1.20](#from-119-to-120) lists, and 1.21.0 adds
`RefusalKind`'s `'source_conflict'` and `web.toJson()` manifest fields
(`auth.sessionCookies`, `routes[].paramFormats`, and `hasWildcardRoutes`)
without breaking changes, which [From 1.20 to 1.21](#from-120-to-121) lists,
and 1.22.0 lets a declared email carry HTML beside its text, which
[From 1.21 to 1.22](#from-121-to-122) lists, and 1.23.0 adds optional
`POPCOMPUTER_OBSERVER.errorObserved` / `eventTracked` hooks, `defineEvents` /
`event` custom product events, `web.toJson().events`, and `testEvents()`
without breaking changes, which [From 1.22 to 1.23](#from-122-to-123) lists,
and 1.24.0 adds server rendering (setupWeb's `ssr`, `@popcomputer/web/react-server`)
without breaking changes, which [From 1.23 to 1.24](#from-123-to-124) lists,
and 1.24.1 keeps failed SSR fallbacks out of shared caches and tightens
`no-browser-globals-in-render` without breaking changes, 1.25.0 and 1.25.1
(never published to npm, carried by 1.26.0) isolate named `routes.scheduled`
jobs per tick, add `pageCache` query-string allowlisting, harden request
database disposal and sign-in sweep batching, and reject null bytes in string
inputs without breaking changes, which [From 1.24 to 1.25](#from-124-to-125)
lists, and 1.26.0 adds `@popcomputer/web/audit` (`popweb-audit`), composable
Oxlint presets and burndown ratchets, and `POPCOMPUTER_OBSERVER.logObserved`
alongside Effect >= 4.0.7, cache, flash, and security fixes without breaking
changes, which [From 1.25 to 1.26](#from-125-to-126) lists, and 1.27.0 adds
`@popcomputer/web/runtime-abi` (`popweb-build-runtime`), `routes.readOnly()`,
Blood-audited capability boundaries and structural route policies, and
`popweb-mutate --matrix` without breaking changes, which
[From 1.26 to 1.27](#from-126-to-127) lists, and 1.27.1 eliminates SSR dev
FOUC (`reloadWorkerModules()` auto-links compiled `?direct` stylesheets,
`vite.hmrHead()` hands them off to HMR `<style>` tags) and adds
`manifestAssets()` for transitive production CSS, and 1.27.2 keeps default
`pageCache` off for non-GET, JSON, and signed-in routes and adds the
`@popcomputer/web/verify` adapter, 1.27.3 wires all 12 `@popcomputer/web/verify`
protocol SUTs directly to real framework internals with `expected_state` checks
and multi-initial `exportMachineTable` support, 1.27.4 adds auto-seeded
DB-resetting `runVerifyCampaign`, `createVerifyBridgeHandler`, and zero-config
`interrogateApp` to `@popcomputer/web/verify`, and 1.27.5 fixes clean-app
verification false alarms (DB row read-back, FK-descendant snapshot restore,
manifest-driven `publicWhen`/shared table scoping, Better Auth flow bootstrap)
and adds automatic write-integrity and email-recipient probes without breaking
changes.
So the path is one jump: make
the 1.0.0 changes below,
install 1.27.5, give each binding its option as [From 1.3 to 1.4](#from-13-to-14)
shows, check the lists in [From 1.4 to 1.5](#from-14-to-15),
[From 1.5 to 1.6](#from-15-to-16), [From 1.6 to 1.7](#from-16-to-17),
[From 1.7 to 1.8](#from-17-to-18), [From 1.8 to 1.9](#from-18-to-19),
[From 1.9 to 1.10](#from-19-to-110),
[From 1.10 to 1.11](#from-110-to-111),
[From 1.11 to 1.12](#from-111-to-112),
[From 1.12 to 1.13](#from-112-to-113),
[From 1.13 to 1.14](#from-113-to-114),
[From 1.14 to 1.15](#from-114-to-115),
[From 1.15 to 1.16](#from-115-to-116),
[From 1.16 to 1.17](#from-116-to-117),
[From 1.17 to 1.18](#from-117-to-118),
[From 1.18 to 1.19](#from-118-to-119),
[From 1.19 to 1.20](#from-119-to-120),
[From 1.20 to 1.21](#from-120-to-121),
[From 1.21 to 1.22](#from-121-to-122),
[From 1.22 to 1.23](#from-122-to-123), [From 1.23 to 1.24](#from-123-to-124),
[From 1.24 to 1.25](#from-124-to-125), [From 1.25 to 1.26](#from-125-to-126) and [From 1.26 to 1.27](#from-126-to-127), and you are done.

The framework's own documents back every step here. They ship in the package,
so the installed copies in `node_modules/@popcomputer/web/` match the version
you installed:

- [`README.md`](README.md): the design, and an index of `docs/`
- [`docs/`](docs/): one short file per task, such as
  [`docs/which-api.md`](docs/which-api.md), which names the API for each task
- [`CHANGELOG.md`](CHANGELOG.md): a section per release
- [`AGENTS.md`](AGENTS.md): the one API to use for each task

## Contents

1. [Before you start](#before-you-start)
2. [Find your starting point](#find-your-starting-point)
3. [From Effect 3](#from-effect-3)
4. [From `honertia`](#from-honertia)
5. [From 0.4, 0.5 and 0.6](#from-04-05-and-06)
6. [From 0.7 to 1.0](#from-07-to-10)
7. [Changes no type error points at](#changes-no-type-error-points-at)
8. [From 1.0 to 1.3](#from-10-to-13)
9. [From 1.3 to 1.4](#from-13-to-14)
10. [From 1.4 to 1.5](#from-14-to-15)
11. [From 1.5 to 1.6](#from-15-to-16)
12. [From 1.6 to 1.7](#from-16-to-17)
13. [From 1.7 to 1.8](#from-17-to-18)
14. [From 1.8 to 1.9](#from-18-to-19)
15. [From 1.9 to 1.10](#from-19-to-110)
16. [From 1.10 to 1.11](#from-110-to-111)
17. [From 1.11 to 1.12](#from-111-to-112)
18. [From 1.12 to 1.13](#from-112-to-113)
19. [From 1.13 to 1.14](#from-113-to-114)
20. [From 1.14 to 1.15](#from-114-to-115)
21. [From 1.15 to 1.16](#from-115-to-116)
22. [From 1.16 to 1.17](#from-116-to-117)
23. [From 1.17 to 1.18](#from-117-to-118)
24. [From 1.18 to 1.19](#from-118-to-119)
25. [From 1.19 to 1.20](#from-119-to-120)
26. [From 1.20 to 1.21](#from-120-to-121)
27. [From 1.21 to 1.22](#from-121-to-122)
28. [From 1.22 to 1.23](#from-122-to-123)
29. [From 1.23 to 1.24](#from-123-to-124)
30. [From 1.24 to 1.25](#from-124-to-125)
31. [From 1.25 to 1.26](#from-125-to-126)
32. [From 1.26 to 1.27](#from-126-to-127)
33. [Tooling after the upgrade](#tooling-after-the-upgrade)
34. [Checklist](#checklist)
35. [A worked example](#a-worked-example)

## Before you start

- **Start from green.** Make sure your tests pass on your current version, and
  commit, so each step below is its own reviewable change.
- **Go in order, and type-check after each step.** Run `bunx tsc --noEmit`
  after every step. The type errors name what is left; the changes no type
  error points at are listed in their own section.
- **From `honertia`, or anything before 0.4, there is no green state until
  the end.** Those releases ran on Effect 3, and 1.2 runs only on Effect 4, so
  your application's own Effect code moves at the same time as the framework.
  Work on a branch, and follow the order in
  [Together with the framework](#together-with-the-framework).
- **Check the peer dependencies.** 1.27.5 needs:

  | Package | Range | Needed when |
  | --- | --- | --- |
  | `effect` | `^4.0.0` | Always |
  | `hono` | `^4.13.27` | Always |
  | `drizzle-orm` | `>=0.45.2 <1.0.0` | You use Drizzle or route model binding |
  | `better-auth` | `>=1.7.16 <1.8.0` | You use the Better Auth integration |
  | `miniflare` | `>=4.0.0 <5.0.0` | You test against Cloudflare D1 |
  | `@types/react` | `>=18` | You use the React page types |
  | `@inertiajs/react` | `>=3.9.1 <4.0.0` | You draw pages on the server (`@popcomputer/web/react-server`) |
  | `react` | `>=19.0.0` | You draw pages on the server |
  | `react-dom` | `>=19.0.0` | You draw pages on the server |
  | `vite` | `>=6.1.0` | You use `reloadWorkerModules` in `vite.config.ts` |
  | `typescript` | `>=7.0.0 <8.0.0` | You run `popweb-mutate` |

  `bun add` installs a release whose peers are below these ranges without a
  warning, so move each peer you use with it. Each floor is the first release with the security fixes for the parts the
  package uses. Hono 5 and Drizzle 1.0 are outside the ranges.

- **Install 1.27.5** with the peers your application uses, removing `honertia`
  if you are on it:

  ```bash
  bun remove honertia                    # if you are on honertia
  bun add @popcomputer/web@^1.27.5 effect@^4.0.0
  bun add 'better-auth@>=1.7.16 <1.8.0'  # if you use Better Auth
  bun add 'drizzle-orm@>=0.45.2 <1.0.0'  # if you use Drizzle
  ```

  Add `hono@^4.13.5` only if your Hono is older than 4.13.5: `bun add` writes
  the range you give, so it would loosen a tighter one, such as `^4.13.10`.
  An exact pin stays exact the same way: an application pinning
  `effect@4.0.5` or `better-auth@1.7.16` adds that version, not the range.
  Better Auth's plugin packages, such as `@better-auth/mcp`, move with
  `better-auth` to the same version.

## Find your starting point

| You are on | Do these sections |
| --- | --- |
| `honertia` 0.1.x | [From Effect 3](#from-effect-3), [From `honertia`](#from-honertia), then [0.7 to 1.0](#from-07-to-10), and each section from [1.3 to 1.4](#from-13-to-14) to [1.26 to 1.27](#from-126-to-127) |
| 0.1.x to 0.3.x | [From Effect 3](#from-effect-3), then [0.7 to 1.0](#from-07-to-10), and each section from [1.3 to 1.4](#from-13-to-14) to [1.26 to 1.27](#from-126-to-127) |
| 0.4.x | [0.4 to 0.5](#04-to-05), [0.5 to 0.6](#05-to-06), [0.6 to 0.7](#06-to-07), then [0.7 to 1.0](#from-07-to-10), and each section from [1.3 to 1.4](#from-13-to-14) to [1.26 to 1.27](#from-126-to-127) |
| 0.5.x | [0.5 to 0.6](#05-to-06), [0.6 to 0.7](#06-to-07), then [0.7 to 1.0](#from-07-to-10), and each section from [1.3 to 1.4](#from-13-to-14) to [1.26 to 1.27](#from-126-to-127) |
| 0.6.x | [0.6 to 0.7](#06-to-07), then [0.7 to 1.0](#from-07-to-10), and each section from [1.3 to 1.4](#from-13-to-14) to [1.26 to 1.27](#from-126-to-127) |
| 0.7.x | [0.7 to 1.0](#from-07-to-10), and each section from [1.3 to 1.4](#from-13-to-14) to [1.26 to 1.27](#from-126-to-127) |
| 1.0.x to 1.2.x | [1.0 to 1.3](#from-10-to-13), [1.3 to 1.4](#from-13-to-14), [1.4 to 1.5](#from-14-to-15), [1.5 to 1.6](#from-15-to-16), [1.6 to 1.7](#from-16-to-17), [1.7 to 1.8](#from-17-to-18), [1.8 to 1.9](#from-18-to-19), [1.9 to 1.10](#from-19-to-110), [1.10 to 1.11](#from-110-to-111), [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.3.x | [1.3 to 1.4](#from-13-to-14), [1.4 to 1.5](#from-14-to-15), [1.5 to 1.6](#from-15-to-16), [1.6 to 1.7](#from-16-to-17), [1.7 to 1.8](#from-17-to-18), [1.8 to 1.9](#from-18-to-19), [1.9 to 1.10](#from-19-to-110), [1.10 to 1.11](#from-110-to-111), [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.4.x | [1.4 to 1.5](#from-14-to-15), [1.5 to 1.6](#from-15-to-16), [1.6 to 1.7](#from-16-to-17), [1.7 to 1.8](#from-17-to-18), [1.8 to 1.9](#from-18-to-19), [1.9 to 1.10](#from-19-to-110), [1.10 to 1.11](#from-110-to-111), [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.5.x | [1.5 to 1.6](#from-15-to-16), [1.6 to 1.7](#from-16-to-17), [1.7 to 1.8](#from-17-to-18), [1.8 to 1.9](#from-18-to-19), [1.9 to 1.10](#from-19-to-110), [1.10 to 1.11](#from-110-to-111), [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.6.x | [1.6 to 1.7](#from-16-to-17), [1.7 to 1.8](#from-17-to-18), [1.8 to 1.9](#from-18-to-19), [1.9 to 1.10](#from-19-to-110), [1.10 to 1.11](#from-110-to-111), [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.7.x | [1.7 to 1.8](#from-17-to-18), [1.8 to 1.9](#from-18-to-19), [1.9 to 1.10](#from-19-to-110), [1.10 to 1.11](#from-110-to-111), [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.8.x | [1.8 to 1.9](#from-18-to-19), [1.9 to 1.10](#from-19-to-110), [1.10 to 1.11](#from-110-to-111), [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.9.x | [1.9 to 1.10](#from-19-to-110), [1.10 to 1.11](#from-110-to-111), [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.10.x | [1.10 to 1.11](#from-110-to-111), [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.11.x | [1.11 to 1.12](#from-111-to-112), [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.12.x | [1.12 to 1.13](#from-112-to-113), [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.13.x | [1.13 to 1.14](#from-113-to-114), [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.14.x | [1.14 to 1.15](#from-114-to-115), [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.15.x | [1.15 to 1.16](#from-115-to-116), [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.16.x | [1.16 to 1.17](#from-116-to-117), [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.17.x | [1.17 to 1.18](#from-117-to-118), [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.18.x | [1.18 to 1.19](#from-118-to-119), [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.19.x | [1.19 to 1.20](#from-119-to-120), [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.20.x | [1.20 to 1.21](#from-120-to-121), [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.21.x | [1.21 to 1.22](#from-121-to-122), [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.22.x | [1.22 to 1.23](#from-122-to-123), [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.23.x | [1.23 to 1.24](#from-123-to-124), [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.24.x | [1.24 to 1.25](#from-124-to-125), [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.25.x | [1.25 to 1.26](#from-125-to-126), then [1.26 to 1.27](#from-126-to-127) |
| 1.26.x | [1.26 to 1.27](#from-126-to-127) only |

`honertia` and `@popcomputer/web` share one version line, so `honertia` 0.1.45
is "0.1.x". The 0.4 to 0.7 sections hardly apply to an application coming from
0.1 to 0.3: its code never had what they change, so the 0.7 to 1.0 steps,
read against your own code, take you the rest of the way.

Every path ends with [Changes no type error points at](#changes-no-type-error-points-at),
[Tooling](#tooling-after-the-upgrade) and the [Checklist](#checklist).

## From Effect 3

`honertia` and releases before 0.4 ran on Effect 3. 1.2 needs Effect 4, and so
does your application's own code: its schemas, services, layers, errors and
tests. For most applications this is most of the upgrade. One application of
about 100,000 lines reported 3,895 type errors right after the install, and
351 once its code that never imports the framework was on Effect 4.

### What Effect publishes

Effect's repository, [Effect-TS/effect](https://github.com/Effect-TS/effect),
holds the migration:

- **`MIGRATION.md`** explains what changed around the code: one version for
  every Effect package, packages merged into `effect`, and unstable modules.
  Read it once, first.
- **`migration/*.md`** are topic guides for changes that are rewrites rather
  than renames: services (`Context.Tag` to `Context.Service`), `Cause`, error
  handling, forking, layer memoization, `FiberRef`, `Runtime`, `Scope`,
  equality, and Schema, the longest.
- **`migration/v3-to-v4.md`** is a reference generated from the API diff:
  every renamed, changed or removed API, one line each, as
  `` - `Old.symbol` -> `New.symbol`: why ``. It is about 17,000 lines: search
  it, never read it whole.

Clone it shallowly into a folder git ignores, and the Effect 3 branch beside
it for when you need to know what an old API did:

```bash
git clone --depth 1 --single-branch https://github.com/Effect-TS/effect .repos/effect
git clone --depth 1 --single-branch --branch v3 https://github.com/Effect-TS/effect .repos/effect-v3
echo '.repos/' >> .gitignore
```

Effect also publishes a skill that drives this migration with a coding agent,
`effect-v3-to-v4` in [Effect-TS/skills](https://github.com/Effect-TS/skills),
which follows the same reference. Where it says to import from
`effect/unstable/...`, follow `MIGRATION.md` instead: Effect 4.0 dropped the
`unstable` segment, so `effect/unstable/http` is `effect/http`.

### Look each API up

For each symbol a type error names, search the reference, then a topic guide
when the entry calls for a rewrite, then Effect 4's source to confirm a
signature before writing code against it:

```bash
# One symbol
rg -n 'Effect\.catchAll`' .repos/effect/migration/v3-to-v4.md

# A module's whole section
rg -n -A 40 '^### `effect/Schema`' .repos/effect/migration/v3-to-v4.md

# Where a v3 import moved
rg -n '^@effect/platform/HttpClient ' .repos/effect/migration/v3-to-v4.md
```

A miss in the import map is not the end: the reference also lists the imports
with no counterpart and the modules removed, each with what to use instead.

### Packages first

Change `package.json` before the first type check, or the errors drown in
imports that no longer resolve:

- **Remove the packages merged into `effect`,** such as `@effect/platform`,
  `@effect/rpc` and `@effect/cluster`, and rewrite their imports by the
  reference's import map: `@effect/platform/HttpClient` is
  `effect/http/HttpClient`.
- **Keep the separate packages,** `@effect/platform-*`, `@effect/sql-*`,
  `@effect/ai-*`, `@effect/opentelemetry` and `@effect/vitest`, on the same
  version as `effect`: in Effect 4 every package shares one version.
- **`honertia` pinned Effect 3 as a dependency of its own,** so removing it is
  what removes the second copy of Effect.

### The renames you will meet most

Each line is from the reference, checked against Effect 4.0's published
types:

| Effect 3 | Effect 4 |
| --- | --- |
| `Context.Tag`, `Effect.Tag`, `Effect.Service` | `Context.Service`. `Effect.Service` generated a `Default` layer; write the `Layer.effect` yourself |
| `Layer.scoped` | `Layer.effect`, which supplies the layer's scope |
| `Effect.catchAll`, `Effect.orElse` | `Effect.catch` |
| `Effect.catchAllCause` | `Effect.catchCause` |
| `Effect.catchSome` | `Effect.catchFilter`, with a `Filter` in place of the function returning an `Option` |
| `Effect.either`, `Either`, `effect/Either` | `Effect.result`, `Result`, `effect/Result`. `Either.right` is `Result.succeed`, `Either.left` is `Result.fail`, and `match` takes `onSuccess` and `onFailure` |
| `Effect.zipRight` | `Effect.andThen` |
| `Effect.fork`, `Effect.forkDaemon` | `Effect.forkChild`, `Effect.forkDetach` |
| `FiberRef.make` | `Context.Reference`, with a default value |
| `Runtime.runPromise` | `Effect.runPromiseWith`, or `Effect.runPromise` when no services are needed |
| `Schema.Literal('a', 'b')` | `Schema.Literals(['a', 'b'])`; `Schema.Literal` takes one value |
| `Schema.Union(A, B)` | `Schema.Union([A, B])` |
| `Schema.decodeUnknown`, `Schema.decode` | `Schema.decodeUnknownEffect`, `Schema.decodeEffect` |
| `Schema.decodeUnknownEither` | `Schema.decodeUnknownExit`, or `Schema.decodeUnknownResult` to keep code shaped by success and failure |
| `Schema.Date` (from a string), `Schema.DateFromSelf` | `Schema.DateFromString`, `Schema.Date` |
| `Schema.parseJson(schema)` | `Schema.fromJsonString(schema)` |
| `Schema.filter(predicate)` | `.check(Schema.makeFilter(predicate))`, or `Schema.refine` for a type refinement |
| `Schema.pattern(re)`, `Schema.minLength(n)`, `Schema.nonEmptyString()` | `.check(Schema.isPattern(re))`, `.check(Schema.isMinLength(n))`, `.check(Schema.isNonEmpty())` |
| `Schema.extend(fields)` | `.mapFields(Struct.assign(fields))` |
| `Schema.transform` | `.pipe(Schema.decodeTo(target, SchemaTransformation.transform({ decode, encode })))` |
| `Schema.transformOrFail` | `Schema.decodeTo` with `SchemaGetter.transformEffect` |
| `schema.annotations({ ... })` | `schema.annotate({ ... })` |
| `Schema.Schema<A, I, R>` as a type | `Schema.Codec<A, I, R>` |
| `ParseResult.TreeFormatter` | `SchemaIssue.makeFormatterDefault()`. The reference names `defaultFormatter`, which Effect 4.0's published types do not export |

```diff
- class Pipedrive extends Context.Tag('Pipedrive')<Pipedrive, PipedriveApi>() {}
+ class Pipedrive extends Context.Service<Pipedrive, PipedriveApi>()('Pipedrive') {}

- const Stage = Schema.Literal('lead', 'won', 'lost')
+ const Stage = Schema.Literals(['lead', 'won', 'lost'])

- const result = yield* Effect.either(syncDeal(deal))
- if (Either.isLeft(result)) ...
+ const result = yield* Effect.result(syncDeal(deal))
+ if (Result.isFailure(result)) ...
```

### Rules that keep the migration honest

- **Never write a compatibility layer** that re-exports the old names. It makes
  the errors vanish and leaves the code between versions for good.
- **No `any` and no `as` casts** to quiet an error after a rename. Such an
  error usually means the replacement has a different shape; go back to the
  reference or the source.
- **No invented APIs.** Every replacement comes from the reference, a topic
  guide or Effect 4's source.
- **The type check is the gate.** Run the tests too, and keep every test's
  intent: rewrite a test for the new API rather than delete or loosen it.

### What no type error shows

Each of these compiles and behaves differently:

- `Schema.UUID` becomes a string with `isUUID()`, which also checks the
  version and variant digits, so some ids v3 accepted are refused. `isGUID()`
  keeps v3's behaviour; use it for ids another system issues.
- `NumberFromString` decodes `""` to `0`, and `"abc"` to `NaN`. Where `0` is a
  valid value, such as an index read from a path, refuse blank text first.
- `mapFields(Struct.assign(...))` drops the struct's checks unless given
  `{ unsafePreserveChecks: true }`; v3's `extend` kept them.
- An `.annotations({ parseOptions: { onExcessProperty: 'error' } })` has no
  effect in Effect 4, so a body schema silently stops refusing unknown fields.
  Pass the options where you decode:
  `validateRequest(Command, { parseOptions: { onExcessProperty: 'error' } })`.
- `Schema.Date` refuses an invalid `Date` that `DateFromSelf` accepted.
- A filter's `message` is a string, not a function.
- `Cause` is flat: a test asserting `{ _tag: 'Fail', error }` asserts
  `{ reasons: [{ _tag: 'Fail', error }] }`.

### Together with the framework

Neither migration can be type-checked alone, because `honertia` runs only on
Effect 3 and 1.2 only on Effect 4. The order that works:

1. Install everything at once (see [Before you start](#before-you-start)).
2. Move the code that never imports the framework to Effect 4, a directory at
   a time. The directories are independent, so the work can run in parallel.
3. At the same time, write the framework's setup: `src/app.ts`, `src/paths.ts`
   and the route registrations (steps 1 to 5 of [0.7 to 1.0](#from-07-to-10)).
4. Then rewrite the actions, which need both.

Commits in between will not type-check; say so in their messages.

## From `honertia`

The package was renamed. The Inertia protocol is unchanged; the imports, the
setup and some names move.

```diff
- import { setupHonertia } from 'honertia'
- import { action, render } from 'honertia/effect'
+ import { setupWeb } from '@popcomputer/web'
+ import { action, render } from '@popcomputer/web/effect'
```

The setup is flatter:

```diff
- setupHonertia(app, {
-   honertia: { version, render, database, schema, bindings },
-   auth,
- })
+ setupWeb(app, { version, render, database, schema, bindings, auth })
```

Each former name has a direct replacement:

| Former name | Name in 1.2 |
| --- | --- |
| `HonertiaDatabaseType`, `HonertiaAuthType`, `HonertiaBindingsType`, `HonertiaAuthUserType`, `HonertiaRouteBindingsType` | One registration of `setupWeb`'s result: `interface Register { web: typeof web }` (step 2 below) |
| `HonertiaService` / `HonertiaRenderer` | `PageService` / `PageRenderer` |
| `honertiaContext` / `honertiaServices` | `webContext` / `webServices` |
| `honertia` middleware / `c.var.honertia` | `web` / `c.var.web` |
| `HonertiaConfigurationError` | `ConfigurationError` |
| `HonertiaStructuredError` | `StructuredError` |
| `HEADERS.HONERTIA` | `HEADERS.INERTIA` |
| `HON_*` error codes | `WEB_*` error codes |

The former names are not exported. Uninstall `honertia`: it is a separate
package, not a wrapper, so install only one framework package.

### From `honertia` 0.1

A 0.1 application sets up as middleware and registers its routes and error
handlers apart. Each piece has a place in 1.2:

| In `honertia` 0.1 | In 1.2 |
| --- | --- |
| `app.use('*', setupHonertia({ honertia: { ... }, effect: { services } }))` | `export const web = setupWeb(new Hono<Env>(), { ... })`, registered (step 2), with services from `web.services(...)` (step 5) |
| `honertia: { auth: (c) => createAuth(c.var.db) }` | `auth: { client: (c, { db }) => createAuth({ db, ... }) }`: `c.var.db` is gone |
| `registerErrorHandlers(app, { component, showDevErrors, envKey, devValue })` | `setupWeb`'s `errors: { component, showDevErrors, envKey, devValue }` |
| `effectRoutes(app)` | `routes` (step 2), with every path in `src/paths.ts` (step 4) |
| `effectAuthRoutes(app, { ... })` | Routes behind `RequireGuestLayer` (step 8), and `routes.all(paths.authApi, betterAuthHandler())` |
| Route options `body:` and `query:`, and `validatedBody<T>()` / `validatedQuery<T>()` | `validateRequest(Schema, { request: { order: ['body'] } })`, one source per schema (step 6) |
| Route option `params:` | A binding, so a missing record is a 404 (step 4); see below |
| `HonertiaService.share(key, value)` in a layer | `shared` in the setup, computed by `routes.provide(shareProps(effect))` (step 3) |
| `import { requiredString, email } from 'honertia'` | `@popcomputer/web/schema` (step 1) |

Three things change without a type error:

- **`effectAuthRoutes` registered Better Auth's handler at `/api/auth/*` for
  you.** Without `routes.all(paths.authApi, betterAuthHandler())`, anything
  that calls Better Auth directly stops working: its client SDK, an OAuth
  provider's callback, or a plugin's own pages and endpoints, such as the MCP
  plugin's sign-in and consent.
- **`params:` answered 404 for a malformed id.** A `{param}` with no binding
  is now a plain parameter read with `validateRequest`, whose failure is a 422
  or a redirect back. Bind the record to keep the 404, or answer
  `ValidationError` with `notFound(...)`.
- **0.1 validated the body before guard layers ran; 1.2 runs the guards
  first,** so a signed-out request with a malformed id goes to sign in, not to
  a 404. And pages receive only the user fields `auth.share` names: 0.1 shared
  the whole user and session, token included.

A webhook becomes an action, which reads its raw body and signature through
`RequestService`. A route another protocol owns entirely, such as an MCP
server, can stay on the Hono app: register it before passing the app to
`setupWeb`, so the framework's middleware never runs for it.

## From 0.4, 0.5 and 0.6

### 0.4 to 0.5

- `TestCaptureService.get` is an Effect value: replace `yield* capture.get()`
  with `yield* capture.get` in test layers and helpers.
- Numeric form values, numeric route bindings and persisted cache timestamps
  reject non-finite numbers.
- `nullableString` accepts scalar values and rejects objects and arrays.
- `declined` decodes `0`, `"0"`, `"false"`, `"no"` and `"off"` to `false`.

### 0.5 to 0.6

- Effect 4 is stable and required: install `effect@^4.0.0`, which no longer
  accepts `4.0.0-rc.*` pre-releases, and apply Effect's own pre-release
  renames (for example `SchemaTransformation.transformOrFail` became
  `transformEffect`, and `Schema.isLengthBetween` became `isBetweenLength`).
  Every package that peers on Effect moves with it: a release built against
  the pre-releases may import modules stable Effect no longer has.
  `@popcomputer/structured-chat` 0.13 and `@popcomputer/document-graph` 0.11
  are the first on stable Effect 4. A patch the application keeps against one
  of those packages' old versions (`patchedDependencies`) does not apply to
  the new one: carry it forward or drop it.
- `createTemplate` renders `<title inertia>`, so `<Head title>` replaces the
  template title. Remove any client-side code that deleted the template's
  title. Server code that edits the rendered document as a string, such as
  one that turned `<title>` into `<title inertia>` or wrote each page's title
  into it, must look for `<title inertia>`: one that requires `<title>` fails
  on every page. The document's other landmarks are `<meta charset="utf-8">`,
  the viewport `<meta>`, the empty `<div id="app"></div>` that follows the
  page's `<script data-page="app" type="application/json">`, and `</head>`.
- `vite.script()` and `vite.hmrHead()` accept a dev server origin as well as a
  port, for a local proxy that serves Vite under its own hostname:

  ```ts
  const viteServer = 'https://vite.myapp.localhost'
  const scripts = [vite.script('/src/main.tsx', viteServer)]
  const head = vite.hmrHead(viteServer)
  ```

### 0.6 to 0.7

Pages that read no data are cached at Cloudflare's edge by default. Check
three things:

- Bind version metadata, so each deploy starts from an empty cache. In
  `wrangler.jsonc`:

  ```jsonc
  "version_metadata": { "binding": "CF_VERSION_METADATA" }
  ```

  In `wrangler.toml`:

  ```toml
  [version_metadata]
  binding = "CF_VERSION_METADATA"
  ```

  Named environments (`[env.staging]`) do not inherit it; repeat it in each.

- Give `cache: 'private'` to routes whose page changes without reading a
  binding or request header, such as one built from an external `fetch()` or
  the current time.
- Middleware that sets `Cache-Control` on every response, such as a blanket
  `no-store`, stops pages from being cached. Set it only when a response has
  no `Cache-Control` yet.
- An application with caching of its own, such as its own `Cache-Control`
  policy or its own use of Cloudflare's Cache API, can keep it and turn the
  page cache off: `pageCache: false` in `setupWeb`.

Workers builds no longer need `drizzle-orm` installed when the application
has no route model binding.

## From 0.7 to 1.0

1.0 replaced most of the 0.x API. Each step shows the 0.7 code it replaces;
skip a step whose code your application never had.

### 1. Import each name from its one entrypoint

`@popcomputer/web/effect` no longer re-exports the validators, the data cache
or the Better Auth integration, and synonyms are gone:

```diff
- import { requiredString, email } from '@popcomputer/web/effect'
- import { cache } from '@popcomputer/web/effect'
- import { betterAuthLogoutAction } from '@popcomputer/web/effect'
+ import { email, requiredString } from '@popcomputer/web/schema'
+ import { cache } from '@popcomputer/web/cache'
+ import { betterAuthLogoutAction } from '@popcomputer/web/auth'

- yield* requireAuth()
+ yield* authorize()
- const signedIn = yield* isAuthenticated
+ const signedIn = (yield* currentUser) !== null
- const value = yield* validate(Schema, input)
+ const value = yield* validateUnknown(Schema, input)
- description: optionalString,
+ description: nullableString,
- import { S } from '@popcomputer/web/schema'
+ import { Schema as S } from 'effect'
```

The entrypoints are:

| Entrypoint | For |
| --- | --- |
| `@popcomputer/web` | `setupWeb`, template helpers, Hono middleware |
| `@popcomputer/web/effect` | Actions, routes, responses, pages, the database, services, errors |
| `@popcomputer/web/schema` | Validators |
| `@popcomputer/web/auth` | The Better Auth integration |
| `@popcomputer/web/cache` | The KV data cache |
| `@popcomputer/web/drizzle` | `rowOf` |
| `@popcomputer/web/endpoint` | `endpoint`, `call` and `openApi` |
| `@popcomputer/web/lint` | `webLint`, in `oxlint.config.ts` |
| `@popcomputer/web/react` | Page component types |
| `@popcomputer/web/paths` | `href` |
| `@popcomputer/web/testing` | Tests |

Error codes start `WEB_` instead of `HON_`.

### 2. Register the setup instead of augmenting

The types the module augmentations restated now come from the values
`setupWeb` takes, and `setupWeb`'s `routes` replaces `effectRoutes(app)`:

```diff
- // src/web-types.ts
- declare module '@popcomputer/web/effect' {
-   interface WebBindingsType { type: Bindings }
-   interface WebDatabaseType { type: ReturnType<typeof createDb>; schema: typeof schema }
-   interface WebAuthType { type: ReturnType<typeof createAuth> }
-   interface WebRouteBindingsType { type: typeof routeBindings }
- }
-
- const app = new Hono<Env>()
- const application = setupWeb(app, { version, render, database, schema, bindings: routeBindings, auth })
- export default app
+ // src/app.ts
+ export const web = setupWeb(new Hono<Env>(), { version, render, database, schema, bindings, pages, paths, auth })
+
+ declare module '@popcomputer/web' {
+   interface Register {
+     web: typeof web
+   }
+ }
+
+ export const { app, routes } = web
+ export default app
```

Delete the augmentation file. An application with services of its own takes
its routes from `web.services(...)` instead (step 5).

0.x also took the setup as middleware, `app.use('*', setupWeb({ ... }))`, and
the error boundary from `registerErrorHandlers(app, options)`. `setupWeb`
takes the Hono app as its first argument, and those options are its `errors`.

### 3. Declare the user, shared props and flash as schemas

The signed-in user comes from the user table, and pages receive only the
fields `share` names. Shared props and flash are declared in the setup, and
shared props are computed by `shareProps`:

```diff
  auth: {
    client,
-   session: AuthSession, // a hand-written copy of Better Auth's user and session
-   share: ({ user }) => ({ id: user.id, name: user.name, image: user.image }),
+   session: betterAuthSession(tableSchema(schema.user)),
+   share: tableSchema(schema.user).mapFields(Struct.pick(['id', 'name', 'image'])),
  },
+ shared: S.Struct({ unreadCount: S.Number }),
+ flash: S.Struct({ success: S.String }),

- declare module '@popcomputer/web/react' {
-   interface SharedProps { unreadCount: number }
- }
```

`schema.user` is Better Auth's user table as `docs/auth-tables.md` names it; use your
own table's key, such as `schema.users`. The session token is
`Redacted<string>`: read it with `Redacted.value`. A
user field you add, such as a role, is a column, and Better Auth reads it
from there:
`additionalFields: betterAuthFields(schema.user, { role: { input: false } })`.
When a Better Auth plugin adds session fields, pass the session table too:
`betterAuthSession(tableSchema(schema.user), tableSchema(schema.session))`.

A 0.x `share` function could add values from the session, such as whether an
administrator is impersonating the user. `share` now encodes the user's record
alone, so share such a value as its own prop: declare it in `shared` and
compute it with `shareProps`, whose Effect reads the session through
`currentUser`.

### 4. Declare paths, bindings and pages

Every path moves to `src/paths.ts`, bindings name their tables, and each
page's props are a schema in `src/pages.ts`:

```diff
- effectRoutes(app).get('/projects/{project}', showProject, { name: 'projects.show' })
+ routes.get(paths.project, showProject, { name: 'projects.show' })

- return yield* redirect(`/projects/${project.id}`, 303)
+ return yield* redirect(paths.project, { project: project.id })

- <Link href={`/projects/${project.id}`}>
+ <Link href={href(paths.project, { project: project.id })}>

- const routeBindings = { project: Project } // an Effect Schema of the row
+ bindings: { project: schema.projects },

- const Show: WebPage<WithSharedProps<{ project: Project }>> = ({ project }) => ...
+ const Show: WebPage<'Projects/Show'> = ({ project }) => ...
```

`redirect` always answers 303; its status argument is gone. Query values go
in its third argument: `redirect(paths.deals, {}, { tab: 'stale' })`.

Registering pages is all or nothing: once `pages` is passed, `render` takes
only registered names, so every page needs a schema. An application with many
pages, whose props have no schemas yet, can upgrade without `pages` and add
them afterwards. Until then, `render` takes props of any declared shape,
interfaces included, whose values JSON carries.

### 5. Give services after registering

`setupWeb`'s `effect.services` moves to `web.services(...)`, called after the
`Register` declaration, which returns the routes. Its `request` layer is built
for each request and its `app` layer once per isolate. The data cache's store
is provided rather than found in a binding named `KV`. The layers need no
type annotations:

```diff
  export const web = setupWeb(new Hono<Env>(), {
    ...,
-   effect: {
-     services: (c) => auditLogFor(c.env.KV),
-   },
  })

- export const { app, routes } = web
+ export const { app, routes } = web.services({
+   app: ClockLive,
+   request: (c) => Layer.merge(auditLogFor(c.env.KV), kvCache(c.env.KV)),
+ })
```

Read vars and secrets with `config.string('NAME')` and
`config.redacted('KEY')`, whose names are checked against the bindings type.

### 6. Validate inside the action, and let failed forms go back

The route options `body`, `query` and `validateBody`, and
`validatedBody<T>()`, are gone. `errorComponent` is gone too: a failed form
now redirects back to the page it came from, which renders with all its
props and the field errors:

```diff
- effectRoutes(app).post('/projects', createProject, { body: CreateProject })
- const input = yield* validatedBody<CreateProject>()
+ routes.post(paths.projects, createProject)
+ const input = yield* validateRequest(CreateProject)

- const input = yield* validateRequest(UpdateProject, { errorComponent: 'Projects/Edit' })
+ const input = yield* validateRequest(UpdateProject)

- return yield* Effect.fail(new ValidationError({ errors: { amount: 'Too low.' }, component: 'Listings/Show' }))
+ return yield* invalid({ amount: 'Too low.' })

- validateRequest(Filters, { request: { profile: 'laravel' } })
+ validateRequest(Filters, { request: { order: ['query', 'body'] } })
```

A form posted without a same-origin `Referer`, as a test often does, goes
back to the page its route names: `routes.post(path, action, { form: paths.page })`.
Use `flash('success', 'Saved.')` before a redirect instead of passing a
message to the next page by hand.

`renderWithErrors(component, errors, props)` and `PageService`'s `setErrors`
are gone. To render a page again in place with its errors, as they did, pass
the errors as a prop: the renderer merges an `errors` prop with flashed ones.

```diff
- return yield* renderWithErrors('Join/New', { websiteUrl: 'Enter a website.' }, props)
+ return yield* render('Join/New', { ...props, errors: { websiteUrl: 'Enter a website.' } })
```

`RequestService`'s `json()` takes no type argument: decode the `unknown` it
returns.

### 7. Use the new database operations

The callback receives the application's own Drizzle client, so Drizzle checks
every column. `asTrusted` and the database argument are gone, and a
transaction runs an Effect:

```diff
- const db = yield* DatabaseService
- yield* dbMutation(db, asTrusted({ ...input, userId: auth.user.id }), (tx, values) =>
-   tx.insert(projects).values(values)
- )
+ yield* dbMutation((db) =>
+   db.insert(projects).values({ ...input, id: crypto.randomUUID(), userId: auth.user.id })
+ )

- yield* dbTransaction(db, async (tx) => {
-   await tx.delete(tasks).where(eq(tasks.projectId, project.id))
-   await tx.delete(projects).where(eq(projects.id, project.id))
- })
+ yield* dbTransaction(Effect.gen(function* () {
+   yield* dbMutation((db) => db.delete(tasks).where(eq(tasks.projectId, project.id)))
+   yield* dbMutation((db) => db.delete(projects).where(eq(projects.id, project.id)))
+ }))

- Effect.catchTag('DatabaseMutationFailed', ...)
+ Effect.catchTag('DatabaseError', ...)
```

Reads use `dbQuery((db) => ...)`. On Cloudflare D1, where `dbTransaction` is
a type error, write with `dbBatch((db) => [...])`.

Domain code that already takes the database client as an argument can keep
it. The lint rules refuse `DatabaseService` in an action
(`no-database-service-in-action`), so read it in one adapter module outside
the actions and hand the client on. Likewise, `Effect.provide` in an action is
refused (`no-provision-in-action`): give the layer to the routes that need it
with `routes.provide(layer)`. A test replaces a service given that way through
`testEnv`'s layer, as it replaces any other.

### 8. Move auth routes onto `routes`

A sign-in action validates its form like any action and returns
`betterAuthRedirect`. The pages are ordinary routes behind
`RequireGuestLayer`:

```diff
- effectAuthRoutes(app, {
-   loginComponent: 'Auth/Login',
-   loginAction: betterAuthFormAction({
-     schema: SignIn,
-     errorComponent: 'Auth/Login',
-     call: (auth, input, request) => auth.api.signInEmail({ body: input, headers: request.headers, asResponse: true }),
-     errorMapper: (error) => ({ email: error.message }),
-     redirectTo: '/projects',
-   }),
-   logoutAction: betterAuthLogoutAction({ redirectTo: '/login' }),
- })
+ routes
+   .provide(RequireGuestLayer)
+   .get(paths.login, action(render('Auth/Login')))
+   .post(paths.login, signIn)
+ routes.post(paths.logout, betterAuthLogoutAction({ redirectTo: paths.login }))
+ routes.all(paths.authApi, betterAuthHandler()) // effectAuthRoutes registered this for you
```

- **`effectAuthRoutes` registered Better Auth's handler at `/api/auth/*`**
  without saying so. Keep it, as above, if anything calls Better Auth there:
  its client SDK, an OAuth provider's callback, an MCP client, a payment
  provider's webhook, or a plugin's own pages. Without it they answer 404,
  and no type error says so.

- `signIn` returns
  `betterAuthRedirect('signInEmail', { body: input }, { redirectTo, errors })`.
  [`docs/sign-in.md`](docs/sign-in.md) shows it in full.
- Validate a sign-in password with `currentPassword`, which never trims it,
  and a new one with `password(...)`.
- Never call `auth.api` from an action: it skips Better Auth's rate limits
  and origin checks. Call an endpoint whose result you need with
  `betterAuthCall(endpoint, { body })`.
- `betterAuthFormAction` is gone. A form whose `call` sent a request to
  Better Auth's handler by path, with fields of its own such as the MCP
  plugin's `oauth_query`, can keep that call in an action: validate the form,
  send it, and answer with a 303 carrying the cookies Better Auth set, or
  `invalid(errors)` for a refusal. `betterAuthRedirect` and `betterAuthCall`
  call an endpoint by its name on Better Auth's instance, so an application
  whose `auth.client` returns a wrapper that loads Better Auth on first use
  keeps its own calls; `betterAuthLogoutAction` works through such a wrapper.
- A signed-out visitor goes to `auth.signInPath` (default `/login`) with the
  page as `?redirect=`, which `intendedUrl(fallback)` returns to after
  signing in. A signed-in visitor on a guest page goes to `auth.homePath`.
- To slow password guessing, add
  `auth.signInLimits: { limiter: 'SIGN_IN_LIMITER', table: schema.rateLimit }`
  and sweep old rows with `routes.scheduled(() => sweepSignInFailures)`.

### 9. Name cache tags by the schema, and rename `cache: false`

Tags name tables by their key in the schema and records as
`table:primaryKey`, so the tags a page carries and the tags a write purges
match. A route that opted out of the page cache says `cache: 'private'`:

```diff
- effectRoutes(app).get('/plans', showPlans, { cache: { maxAge: 300, tags: ['plan_prices'] } })
+ routes.get(paths.plans, showPlans, { cache: { maxAge: 300, tags: ['planPrices'] } })

- effectRoutes(app).get('/weather', showWeather, { cache: false })
+ routes.get(paths.weather, showWeather, { cache: 'private' })

- const responses = yield* ResponseCacheService
- yield* responses.purge({ tags: [`project:${project.id}`] })
+ yield* purgeCache(recordCacheTag('projects', project.id))
```

`cacheInvalidate` and `cacheInvalidatePrefix` no longer fail, so remove any
`Effect.catchTag('CacheError', ...)` on them.

### 10. Test through the application

`describeRoute`, `createRouteTester` and `TestLayer` are gone. A test calls
`app.request` with `testEnv`, signs in with `signedIn`, and uses a real
database of the production family: PGlite for Postgres, or Miniflare's D1
through `testD1`:

```diff
- const res = await app.request('/projects/project-1', {}, {
-   ...bindings,
-   __testLayer: Layer.merge(TestLayer.Auth.withUser({ id: 'user-1' }), TestLayer.Database.inMemory()),
- })
+ const res = await app.request(
+   '/projects/project-1',
+   { headers: { 'X-Inertia': 'true' } },
+   testEnv(signedIn({ id: 'user-1' }), testBindings, { database: testDb })
+ )
+ const page = await readPage(res, 'Projects/Show')
```

A field error in `page.props.errors` is a message, or an error bag's
messages, and `signedIn`'s default user is named `Test User`. An application
whose `auth.session` adds required fields, such as a role, passes them to
`signedIn`.

A 0.x test that built a small application of its own, with only the routes
under test and stand-ins for the services they use, can stay one rather than
move onto the real application. `setupWeb` returns its `routes`, and the
stand-ins move to `.services`:

```diff
- const app = new Hono<Env>()
- app.use('*', setupWeb({ version: 'test', render, effect: { services: () => fakes } }))
- effectRoutes<Env, Services>(app).post('/api/contact', createContactMessage)
- registerErrorHandlers(app, { showDevErrors: false })
+ const { app, routes } = setupWeb(new Hono<Env>(), {
+   version: 'test',
+   render,
+   errors: { showDevErrors: false },
+ }).services({ request: () => fakes })
+ routes.post('/api/contact', createContactMessage)
```

`buildContextLayer`, which gave an Effect a request's services outside a
route, is gone: give the Effect the services it reads, or run it with
`routes.run(effect, env)`, which gives it those an action has.

Moving tests onto the real application brings up:

- **The build manifest.** An `app.ts` that computes its version with
  `createVersion(manifest)` imports `dist/manifest.json`, which exists only
  after `vite build`. Build before testing (a `postinstall` script does it on
  a fresh clone), or keep the import in a module of its own and replace it
  in a test preload.
- **A database binding.** `signedIn` still loads the session through the
  request's database, so a test env without one answers 503
  (`SessionLookupUnavailable`) before any action runs.
- **D1's limit of 100 bound parameters.** Seed data inserted in one statement,
  as `bun:sqlite` allowed, fails on D1 with `too many SQL variables`: insert
  it in chunks.
- **Speed.** Real D1 databases are slower than `bun:sqlite` stand-ins; a
  suite of 1,000 tests went from 11 to 27 seconds.

If you ran tests on 1.1.0, its `testD1` left a `miniflare-*` directory in the
system's temporary directory on every run, tens of megabytes for a large
schema. 1.2.0 leaves none; delete the old ones once no test is running.

### 11. Replace the `popweb` CLI

The package has no CLI:

```diff
- bunx popweb routes --app src/app.ts --json
+ routes.toJson()
- bunx popweb check --app src/app.ts
+ bunx tsc --noEmit
- bunx popweb db:migrate
+ bunx drizzle-kit migrate               # Postgres
+ bunx wrangler d1 migrations apply DB   # Cloudflare D1
- bunx popweb generate:openapi --app src/app.ts
+ openApi(endpoints, info)               # from @popcomputer/web/endpoint
```

Delete `.popweb-applied.json`: drizzle-kit and Wrangler record applied
migrations in the database itself. The generators have no replacement; write
actions from the examples in `docs/` and `AGENTS.md`. Remove `popweb`
scripts from `package.json`.

### 12. Give a helper that reads a route model its requirement

A helper annotated `Effect.Effect<A, E, BoundModels>` that calls
`bound('project')` requires `BoundRequirements<'project'>` instead. An action
that reads a model its route's path does not bind is a `missingRouteModels`
type error where the route is registered:

```diff
- const ownProject: Effect.Effect<Project, BoundModelError, BoundModels> = ...
+ const ownProject: Effect.Effect<Project, BoundModelError, BoundRequirements<'project'>> = ...
```

### Reading the type errors

A type error where a route is registered names what is missing:

| Error | Means | Fix |
| --- | --- | --- |
| `missingServices` | The action uses a service the setup does not provide | Provide it in `web.services(...)` or with `routes.provide(layer)` |
| `unhandledErrors` | The action fails with an error that is not the framework's | Answer it with `Effect.catchTag`. For a failure the action cannot answer, such as another system being down, pipe that call through `Effect.orDie`: the request answers 500 and the error observer receives the failure. Never over `authorize()`, `bound()`, `validateRequest` or the database |
| `missingRouteModels` | The action reads a `bound()` model its path does not bind | Add the `{param}` to the path, or stop reading the model |
| An error at `render(...)` | The page or its props differ from `src/pages.ts` | Match the page schema |
| `'web' implicitly has type 'any'` (TS7022) | A `setupWeb` value reads the registration, such as a service using `dbQuery` | Move it to `web.services(...)` |

A list cut off with `... 7 more ...` shows whole with
`"noErrorTruncation": true` in `tsconfig.json`. [Reading the type
errors](docs/type-errors.md) explains each one in full.

## Changes no type error points at

These compile unchanged and behave differently. Check each against your
application and its tests.

**Requests and validation**

- **Cross-site writes are refused.** A `POST`, `PUT`, `PATCH` or `DELETE`
  whose `Origin` (or `Referer`) names another origin gets a 403. A request
  with neither header, such as a webhook, passes, and so does one with a
  token in its `Authorization` header, such as `Bearer` (not `Basic`, which
  a browser resends by itself). List a native app or another site that posts in
  `security: { verifyOrigin: { allowedOrigins: ['https://admin.example'] } }`.
- **API clients get JSON.** A request that asks for no HTML but sends an
  `Accept` header (`fetch`'s `*/*`) or an `Authorization` header is a JSON
  client: its failures are JSON, and a signed-out one gets a 401 instead of a
  redirect to sign in. So is a request whose User-Agent names a command-line
  or AI client (`curl`, `claude`, `CLI`): a page checked with `curl` answers
  JSON, and a signed-out one a 401. An Inertia visit always gets Inertia's
  page protocol.
- **Route parameters can't be overwritten.** A body or query field with the
  same name as a route parameter and a different value fails validation. It
  used to replace the parameter.
- **Every invalid field is reported**, not only the first, and an absent
  field reads "This field is required" rather than "Missing key".
- **Form lists nest.** `validateRequest` reads fields named
  `lines[0][quantity]` or `lines.0.quantity` into objects and lists, and every
  value of a `tags[]` field.
- **An invalid query on a page visit renders the error page** with a 422.
- **`invalid(...)` sends the form back with a GET of its page.** If that GET
  does something, such as recording that a document was viewed, render the
  page with an `errors` prop instead.

**Responses**

- **`redirect` always answers 303,** where a 0.x route may have answered 302.
- **`httpError(status, message)` without a body renders the error page** for
  a browser visit; a JSON client still gets JSON.
- **`file(bytes, { filename })` downloads.** It sends
  `Content-Disposition: attachment`; to show a file inline under a name, set
  that header yourself.
- **`render` answers 200 unless given a status.** A page that reports
  something missing passes it as the third argument:
  `render('Signing/LinkInvalid', {}, { status: 404 })`.

**Route models**

- **Models load when the action first calls `bound()`.** A route whose action
  never calls `bound('project')` no longer answers 404 for a missing project,
  and a `{param}` with no binding is a plain parameter you read with
  `validateRequest`. On a route that needs a signed-in user, call
  `authorize()` before `bound()`.

**Uploads**

- **Upload families leave out active content.** `upload({ types: ['image/*'] })`
  no longer accepts SVG, and no family accepts HTML or XML; name
  `'image/svg+xml'` to accept SVG.
- **Uploads are checked against their contents.** A PNG, JPEG, GIF, WebP,
  AVIF, HEIC, BMP, PDF or ZIP must start with its signature, so an HTML page
  sent as `image/png` is refused. Decoding an upload now reads the file, so
  decode it with `validateRequest` or `S.decodeUnknownEffect`, not
  synchronously.
- `file()` sends `X-Content-Type-Options: nosniff`, and sandboxes such a file
  shown inline.

**Caching**

- **Caching is stricter.** Cached responses vary on `Cookie`, so a visitor
  with any cookie renders afresh. A response without `Cache-Control` gets
  `no-store` when it is signed in or sets a cookie, and `private, no-cache`
  otherwise. `purges: true` on a route without a `{param}` throws at
  registration.
- **The data cache keeps its keys under `popweb:cache:`**, so a KV namespace
  can hold your other data too. Entries cached before the upgrade read as
  misses once, are computed again, and expire on their own.

**Security headers**

- **Every response refuses framing** unless it sets its own headers: it gets
  `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`
  and `frame-ancestors 'none'` in its `Content-Security-Policy`. If you embed
  your own pages in iframes, set `security: { headers: { frames: 'same-origin' } }`,
  or `false` for none.

**Better Auth**

- **`betterAuthHandler` is a function:** register it as
  `routes.all(paths.authApi, betterAuthHandler())`. If your Better Auth
  config declares user fields with `input: true`, name the ones visitors may
  set: `betterAuthHandler({ settable: ['timeZone'] })`.
- **`effectifyBetterAuth` is removed,** with `BetterAuthEffectApi`,
  `BetterAuthEffectClient`, `BetterAuthBoundaryFailure` and
  `BetterAuthActionResult`. Use `betterAuthRedirect` and `betterAuthCall`
  from an action. Code outside an action calls Better Auth's own `auth.api`.
- **Better Auth must be 1.7.7 or a later 1.7.x,** the releases the
  framework's Better Auth tests pass against. It used to accept every 1.x.
- **A database that ran Better Auth 1.7.0 through 1.7.2 has a required
  `account.issuer` that 1.7.3 and later never write.** Every sign-up and
  account link then fails, and Better Auth refuses to start: `Required columns
  Better Auth never writes: account.issuer`. Check with
  `SELECT * FROM account LIMIT 0` (use your table's name). If the column is
  there, relax it before deploying 1.7.7, as Better Auth's
  [1.7 upgrade guide](https://www.better-auth.com/docs/guides/1-7-upgrade-guide)
  says, and drop the unique index on `issuer` and `accountId`. SQLite and D1
  cannot drop `NOT NULL` in place, so rebuild the table in a migration:

  ```sql
  CREATE TABLE account_next (/* the same columns in the same order, with issuer TEXT */);
  INSERT INTO account_next SELECT * FROM account;
  DROP TABLE account;
  ALTER TABLE account_next RENAME TO account;
  -- Recreate the table's other indexes, leaving out the one on issuer.
  ```

  Make the column optional in the Drizzle schema too. Dropping it is
  separate cleanup.

**Errors**

- **Production errors say less.** Production JSON errors no longer include
  `docs` or `fixes`, and a client that matches error codes reads `WEB_`
  instead of `HON_`.
- **Every 404 has the same message in production:** "Nothing was found at
  this address.", whatever `notFound(...)` or `httpError(404, message)`
  said, so a response cannot tell a missing record from one the visitor may
  not see. A page that shows the server's message for a failed `fetch`, such
  as a form that says which agency is no longer listed, now shows that
  sentence instead. Development keeps the message, so the application's own
  tests still pass and only production changes; test with
  `ENVIRONMENT: 'production'` in the bindings to see what a client gets.
  Give each 404 whose message a page shows a body that carries it, which
  production keeps:

  ```ts
  import { Schema as S } from 'effect'
  import { httpError } from '@popcomputer/web/effect'

  const ShownMessage = S.Struct({ message: S.String })

  /** A 404 whose message a page shows, kept in the body in production. */
  export const notFoundShown = (message: string) =>
    httpError(404, message, ShownMessage, { message })
  ```

  The page reads the envelope's `body.message` before its `message`. A 404
  no page shows needs nothing.
- **Expected 4xx failures are no longer logged as errors** by the framework,
  but `EffectErrorObserverService` still receives them. An observer that
  reports everything should skip them.
- **An action can no longer fail with its own errors.** `honertia` answered a
  failure the action did not handle with a 500; 1.2 refuses to register the
  action (`unhandledErrors`). Answer each failure, or turn one the action
  cannot answer into a defect with `Effect.orDie`, as
  [Reading the type errors](#reading-the-type-errors) shows.

## From 1.0 to 1.3

Nothing to change. Install the newest 1.3 release:

```bash
bun add @popcomputer/web@~1.3.0
```

What 1.1.0 brought:

- **A page loaded during a deploy reloads instead of staying blank.** For a
  few seconds after `wrangler deploy`, the previous version can still answer
  at some edge locations, with a page naming scripts the new deploy no longer
  serves. `createTemplate` now inlines a small script that reloads the page
  when one of its own scripts or stylesheets fails to load: at once, then
  after 2 and 4 seconds, at most three times a minute, so it never loops.
- **`TEMPLATE_SCRIPT_HASH`.** If your application sends its own
  `Content-Security-Policy` with a `script-src`, allow that script:

  ```ts
  import { TEMPLATE_SCRIPT_HASH } from '@popcomputer/web'

  const scriptSrc = `script-src 'self' ${TEMPLATE_SCRIPT_HASH}`
  ```

What 1.2.0 brings:

- **`render` takes a status:** `render('Signing/LinkInvalid', {}, { status: 404 })`
  answers 404, as a visit and as the Inertia page object.
- **`render` takes props an interface declares,** without a page registry,
  whose values JSON carries.
- **A test's fake replaces a service a route gives** with `routes.provide()`,
  as it replaces those `web.services(...)` gives. The fake is built once a
  request.
- **`testD1` leaves no temporary files behind.**
- **One way to answer 500.** A failure an action cannot answer, such as
  another system being down, goes through `Effect.orDie` on that call, and the
  development error page names it.

What 1.2.2 brings:

- **An Inertia visit gets Inertia's page protocol whatever its User-Agent
  says.** A browser or agent whose User-Agent names `claude`, `curl` or
  `CLI` got JSON errors an Inertia client cannot read.
- **Signing out of a Better Auth loaded on first use ends the session.** An
  application that wraps Better Auth to keep it out of a Worker's startup
  only had its cookies cleared; `betterAuthRedirect` and `betterAuthCall` now
  say why they cannot call through such a wrapper.
- **`web.services`' `request(c)` runs only when an action does,** not for
  every request: a plain Hono route, such as a media file or a redirect, no
  longer builds the application's services.

What 1.2.3 brings:

- **A sign-in keeps its new session** when the browser still held a session
  the database no longer had (revoked elsewhere, or by a password reset), or
  one Better Auth was extending. The old session's expiry or renewal was
  written after the new session's cookie, so a sign-in through Better Auth's
  handler, or an action returning Better Auth's cookies, looked accepted and
  the next page was signed out, or still the previous user.

What 1.3.0 brings:

- **The Worker's vars and secrets can be declared once,** with `defineEnv`
  from `@popcomputer/web/env` in `src/env.ts`: each one's schema, whether it
  is a secret, whether the Worker needs it, and how to generate it.
  `EnvBindings<typeof env>` types the bindings, and `setupWeb`'s `env` checks
  each isolate's bindings before it serves, failing requests with
  `EnvInvalid`, which names each missing or invalid one and never a value.
  It's optional; an application without `env` works as before. When you add
  it, give `testEnv` every var and secret it requires, since tests go through
  the same check. [Vars and secrets](docs/env.md) shows it, and `checkEnv`
  for a script that checks them before a deploy.
- **The documentation is one short file per task,** in `docs/`, which the
  package ships as `node_modules/@popcomputer/web/docs/`. The README keeps
  the overview and links to each file, and
  [`docs/which-api.md`](docs/which-api.md) names the file for each task. A
  link to one of the README's old sections finds it under the same heading
  in its file there.

## From 1.3 to 1.4

Your routes answer as before: a binding that names only its table still
loads any record its path names. What changes is that each binding now says
who may load its record, beside its table, instead of each action checking.
Install the newest 1.4 release:

```bash
bun add @popcomputer/web@~1.4.0
```

`bun run check` then reports `require-binding-access` on each binding that
does not say. For each, give the option that does, and delete the check it
replaces:

- A record only its owner sees: `routeBinding(schema.projects, { ownedBy: 'userId' })`,
  whose column references the users table, `.references(() => user.id)`;
  `setupWeb` fails on one that doesn't. Delete the action's `if (project.userId !== auth.user.id) return yield* notFound('Project')`,
  and a guard layer that did only that. Another user's record is now the
  404 a missing one is, from the lookup's own query.
- A record anyone sees when a column says so: `{ publicWhen: { visibility: 'public' } }`,
  or `{ publicWhen: { isPublic: true } }`.
  Its owner's pages bind the same table a second time, with `ownedBy`,
  under another name and path.
- A record anyone sees: `{ public: true }`.
- A record a guard layer decides, such as an organization its membership
  guard checks: `{ guarded: true }`.
- A record loaded only under its parent: `scope: { project: { foreignKey: 'projectId' } }`,
  so the parent's option decides.

```diff
- bindings: { project: schema.projects, task: schema.tasks },
+ bindings: {
+   project: routeBinding(schema.projects, { ownedBy: 'userId' }),
+   task: routeBinding(schema.tasks, { scope: { project: { foreignKey: 'projectId' } } }),
+ },
```

To move binding by binding, report the rule as a warning until each says:
`webLint({ 'require-binding-access': 'warn' })`.

A guard that decides who may load a `guarded: true` record is made with
`guard(...)`: `guard(CurrentMember, Effect.gen(...))` in place of
`Layer.effect(CurrentMember, Effect.gen(...))`, as
[Guards and roles](docs/guards.md) shows. Three more changes:

- Hono must be 4.13.5 or later and Drizzle ORM 0.45.2 or later:
  `bun add hono@^4.13.5 'drizzle-orm@>=0.45.2 <1.0.0'` if yours are older.
- `url` and `nullableUrl` accept only `http:` and `https:` links. A form
  that took a `mailto:` link takes an email instead and builds the link in
  the page.
- A route's `cache` option stores nothing that read a request header, a
  cookie or request state. A cached page that read `Accept-Language`, say,
  renders afresh each time: give each language a path of its own to cache it.

## From 1.4 to 1.5

Install the newest 1.5 release:

```bash
bun add @popcomputer/web@~1.5.0
```

1.5.0 fixes what a security audit of 1.4.2 found, and most applications
change nothing. Check each item against yours:

- **The Better Auth template.** An application built from `docs/auth.md`'s
  `createAuth` adds `requireEmailVerification`, an email sender and a
  verify-email action, as its "Proving an address" section shows. Sign-up
  then signs no one in until the emailed link is followed. The link opens a
  page whose button posts its token, so a mail scanner's fetch of it proves
  nothing.

  1.4's template signed every sign-up in and proved no address, so a session
  it gave someone who registered another person's address still signs them
  in after the upgrade. Right after the new template is deployed, end the
  sessions of every user whose address is unproven, once: as a migration
  applied after the deploy, or on D1 with
  `wrangler d1 execute DB --remote --file end-unproven-sessions.sql`.

  ```sql
  DELETE FROM session WHERE user_id IN (SELECT id FROM "user" WHERE email_verified = false);
  ```

  Every member who joined under 1.4 is unproven too, so their password is
  refused until they prove their address. Give `emailVerification`
  `sendOnSignIn: true`, which emails them the link when their password is
  right; whoever chose an account's password can then have its address sent
  a link at will, so keep the email's warning. Or have them sign in by magic
  link, which proves the address and revokes a password someone else chose,
  then set a password by a reset. Never mark existing users verified in bulk:
  that proves every address someone else registered under 1.4.
- **Better Auth's `baseURL`.** One that copied the quick start declares
  `APP_URL: variable(S.String)` in `src/env.ts` and passes it as `baseURL`
  (or gives Better Auth `baseURL: { allowedHosts }`), so emailed links never
  follow the host a request arrived on.
- **Hand-composed stacks.** One composed as `docs/lower-level.md` shows puts
  `webDefaults()` first in its stack, for setupWeb's security headers and
  cross-site check. `web()` now sends a private Cache-Control itself where
  nothing set one.
- **Access checks the page cache cannot see.** A route whose access check
  runs in a layer not made with `guard()`, or in Hono middleware added after
  `setupWeb`, gets `cache: 'private'`. Routes a `guard()` or
  `routes.middleware(...)` decides for are no longer default-cached, and with
  `setupWeb`'s `middleware` option pages are default-cached only when the
  application sets `pageCache: true`.
- **Basic auth from other origins.** An API client that authenticates with
  `Basic` from another origin is listed in
  `security.verifyOrigin.allowedOrigins`. A `Bearer` token is unaffected.
- **Names in URLs.** A name a visitor chose that a URL carries is validated
  with `alphaDash`: `href()`, the redirect helpers and an endpoint's `call()`
  throw for an empty, `.` or `..` placeholder value, which answers 500 in an
  action.
- **Large bodies.** An action that takes uploads or JSON over 1 MiB passes
  `validateRequest(Schema, { bodyLimit })`, or `setupWeb` takes `bodyLimit`
  for every action. A larger body is refused with a 413. `RequestService`'s
  `json()` and `parseBody()` read within the same limit, so an action that
  reads an upload there passes `parseBody({ bodyLimit })`: their refusal,
  `BodyTooLarge`, reaches an action that catches every failure as its own
  error rather than a 413, and no test sending a small file sees it.
- **Jobs that purge.** A job that calls `purgeCache` is safe to repeat: a
  failed purge now fails `routes.run` and `routes.scheduled`, and a queue
  retries its message.

Changes you may notice without acting on them:

- Signed-in pages answer `Cache-Control: no-store`, not `private, no-cache`,
  and are encrypted in the browser's history; the first page after sign-out
  clears it.
- A redirect to a `javascript:` or `data:` URL answers 500.
- A form field's list index more than 20 past the number of items sent stays
  a key, so `a[21]` alone fails to decode as a list. A form whose rows can be
  removed renumbers the rows it sends.
- `file()` sandboxes every inline body except images other than SVG, PDFs,
  plain text, JSON, audio and video, and `text/*` no longer admits `text/rdf`.
- A failed validation lists at most 100 fields, and the error observer
  receives no submitted value.

[CHANGELOG.md](CHANGELOG.md) has the detail of each.

## From 1.5 to 1.6

Install the newest 1.6 release:

```bash
bun add @popcomputer/web@~1.6.0
```

1.6.0 fixes what a second security audit found in the changes 1.5.0 made,
and adds lint rules and the agent fence. Most applications change only what
the new lint rules report. Check each item against yours:

- **The new lint rules.** `webLint()` turns on six new rules:
  `no-floating-effect`, `no-module-level-mutable-state`,
  `no-testing-in-production`, `no-server-imports-in-pages` and
  `require-disable-reason` as errors, and `explain-security-loosening` as a
  warning. Run `bunx oxlint` and fix what they report. A setting that weakens
  a protection on purpose keeps its warning, or takes
  `// oxlint-disable-next-line popcomputer-web/explain-security-loosening -- <reason>`.
  A module only the browser runs that `no-module-level-mutable-state`
  reports, such as a store or a cache its components share, moves under
  `src/components/`, which the rule reads as browser code, rather than taking
  a disable comment. [Lint rules](docs/lint-rules.md) describes each.
- **Plugin fields in `settable`.** Browser code that sets a plugin's user
  field through Better Auth's API, such as signing up with the username
  plugin's `username`, names it: `betterAuthHandler({ settable: ['username'] })`.
  `betterAuthHandler` now refuses plugins' user fields that `settable` does
  not name, as it refuses the application's own `input: true` fields. No
  type check, lint rule or test reports a field left out until a visitor
  sends it and gets a 400, `This request sets username, which visitors may
  not set through this API.` Find the browser's calls that send user fields
  first, `grep -rnE "updateUser|signUp\.|update-user|sign-up/" src`, and name
  each field they send.
- **The verification link.** An application that adopted 1.5.0's single
  `routes.get(paths.verifyEmail, verifyEmail)`, which proved the address on
  any fetch of the link, a mail scanner's included, registers
  `showVerifyEmail` there and `verifyEmail` on `.post`, and declares the
  `Auth/VerifyEmail` page, as `docs/auth.md` shows.
- **Sessions from 1.4.** An application that came from 1.4 under 1.5.0's
  guide runs, once, the SQL in [From 1.4 to 1.5](#from-14-to-15)'s template
  item. It ends the sessions 1.4's template gave users whose address nobody
  proved, which still sign them in.
- **Better Auth's limits in the database.** An application with
  `auth.signInLimits` whose `betterAuth` sets `rateLimit: { storage:
  'database' }`, as the README before 1.0 did, sets `storage: 'memory'`.
  Better Auth's database storage deletes the rows of its `rateLimit` table by
  age, the account counts among them, so every request now fails with a
  message naming the fix until it changes, as a misconfigured env does: the
  first request in development or a test shows it, not only a sign-in.
- **Guards beside other layers.** A guard is provided on its own, before any
  layer or guard that reads a record under the one it decides for. A layer
  merged beside a guard (`Layer.merge(guard(...), Breadcrumbs)`) that reads
  such a record, or a guard that reads a record under a guarded one before
  that record's own guard, now answers 500 `WEB_RTE_606_BINDING_ACCESS_INVALID`
  for everyone, members included, and runs no query.
- **Binding options that say nothing.** A route binding whose access option
  has an empty value, such as `ownedBy` read from an absent setting, or
  `public: false`, fails when `setupWeb` is called, with
  `WEB_RTE_606_BINDING_ACCESS_INVALID`. Give it the option that says who may
  load its record.
- **Organization slugs.** An application using Better Auth's organization
  plugin refuses slugs that are not `alphaDash` in its `organizationHooks`,
  as `docs/auth-plugins.md` shows: the plugin accepts `..`. `href()` and the
  redirect helpers now leave such a placeholder unfilled instead of throwing,
  so one stored value breaks only its own link.
- **Error telemetry.** An error observer that read a concrete value from
  `context.request.url`, `context.route.params` or the Referer now gets
  `[redacted]` values, the route's pattern and the Referer's origin.

Changes you may notice without acting on them:

- Every page rendered to a visitor who is not signed in clears Inertia's
  history, and with it the prefetch cache, and so does the first page after
  signing in.
- A page rendered to a user that the application's own layer gives as
  `AuthUserService` is encrypted in history and answers `no-store`, as a
  Better Auth session's page does.
- A request header read by `setupWeb`'s `middleware`, its `database`
  factory, its `render` template, `routes.middleware(...)` or
  `prefixMiddleware(...)` makes a `cache: { maxAge }` route answer
  `no-store`. The default page cache no longer stores a page a guard decides
  for, however the guard was composed, or a page under `prefixMiddleware`.
- An error thrown by `setupWeb`'s middleware gets the response policy's
  headers.
- `betterAuthHandler` answers 415 to a sign-in or a call that writes the user
  whose `Content-Type` is not plainly JSON or a form.
- A change-email link completes only in a browser signed in to the account
  that asked; a signed-out visitor who follows it is sent to sign in.
  `betterAuthRedirect`, `betterAuthCall` and `betterAuthHandler` can fail
  with `UnauthorizedError`.
- `/verify-password` and `/delete-user` are limited per client address, and
  a username sign-in counts against the account the plugin's normalizer
  finds.
- A request of more than 1000 values is validated up to its first invalid
  field.
- `file()` sandboxes a download whose type is not inert.
- A SQLite error that is not a constraint's is always a `DatabaseError`.
- `redirectNow`, and work given to `runInBackground` or `schedule`, purge
  what they name; `purgeCache` from work that outlived its request is a
  defect.

[CHANGELOG.md](CHANGELOG.md) has the detail of each.

## From 1.6 to 1.7

Install the newest 1.7 release:

```bash
bun add @popcomputer/web@~1.7.0
```

1.7.0 fixes four security issues in the state the framework keeps between
requests, and adds `@popcomputer/web/fuzz`. Most applications change
nothing. Check each item against yours:

- **The magic link.** An application with Better Auth's magic-link plugin
  emails a link to a page a GET renders, whose button posts the token to the
  action that calls `betterAuthRedirect('magicLinkVerify', ...)`, as
  [`docs/auth-plugins.md`](docs/auth-plugins.md) shows, never Better Auth's
  own `url`. Better Auth's token signs in once, whoever sends it, so an
  action that signs in on the link's GET gives the session to a mail
  scanner's or a link preview's fetch, and the member's own click finds the
  link expired. The verify-email link works this way since 1.6.0.
- **`tagCache` after the response.** A call to `tagCache` from work that
  outlived its action, such as `background()`'s, fails with a defect naming
  the call, as a late `purgeCache` does: the response it meant to tag was
  already stored, and the tags reached nothing. Call it in the action,
  before it returns.
- **Sign-in limit settings.** `setupWeb` refuses `auth.signInLimits.failures`
  whose `max` is not a whole number of at least 1, or whose `window` or
  `cooldown` is not a positive duration. Give a value read from a setting
  that may be missing, such as `Number(...)` of an unset variable, a
  default: a `NaN` turned the cooldown off.

Changes you may notice without acting on them:

- Each password sign-in writes its account's row in `auth.signInLimits`'
  table before its password is checked, unless the account is cooling
  down, and a success deletes it, where only a failure wrote one. Guesses sent together count against each other,
  and a count lasts `failures.window` past the end of its cooldown.
- A signed-in page's Inertia `version` is the assets' version, `~`, and 12
  hex digits naming its user, so Back in a tab whose page went to another
  member, or to a guest, asks the server. `web()` takes such a version as
  current.
- `intendedUrl` refuses a `redirect` whose dot segments resolve to a path
  beginning `//`, such as `/%2e//evil.test`, and returns its fallback.
- `cacheGet` misses an entry one of whose tags was purged since it was
  stored, as `cache` does, and `cacheSet` takes the Effect that reads its
  value, so a purge during the read counts.
- An endpoint reads a `Date` body field from its ISO string, as `call` sends
  it, and `call` leaves out a field given as `undefined` rather than sending
  `null`.
- `href` and `redirect` leave a placeholder unfilled for text with a lone
  surrogate, and a session cookie expired with a past `Expires` date clears
  Inertia's history, as `Max-Age=0` does.

To fuzz the application's own routes with the tools the framework's suite
runs on, see [Fuzzing](docs/fuzzing.md).

[CHANGELOG.md](CHANGELOG.md) has the detail of each.

## From 1.7 to 1.8

Install the newest 1.8 release:

```bash
bun add @popcomputer/web@~1.8.0
```

1.8.0 adds `@popcomputer/web/vite` and widens two lint rules to a page's
components. Check each item against yours:

- **The Worker under Vite's dev server.** An application whose Worker runs
  inside Vite's dev server, as the demo's `bun run dev` runs it with
  Cloudflare's Vite plugin, adds `reloadWorkerModules()` from
  `@popcomputer/web/vite` to `vite.config.ts`'s plugins, as
  [`docs/installation.md`](docs/installation.md) shows. Without it, an edit
  to an action or to `src/routes.ts` runs `src/routes.ts` again on the routes
  already loaded, and every request fails with `GET /login is registered
  twice` until the dev server restarts.
- **Server code in a component.** `no-server-imports-in-pages` reports a file
  under `src/components/` or `src/layouts/` that imports server code, such
  as `drizzle-orm`, `@popcomputer/web/effect` or the schema, as it reports a
  page: the component ships to the browser. Give the component what it shows
  as props from its page. Type-only imports still pass.

Changes you may notice without acting on them:

- `no-module-level-mutable-state` passes a component's or a layout's
  module-scope `let`, or a `Map` its hook changes, as it passes a page's: the
  module runs in one visitor's browser.
- The `registered twice` error's hint names `reloadWorkerModules()`.

[CHANGELOG.md](CHANGELOG.md) has the detail of each.

## From 1.8 to 1.9

Install the newest 1.9 release:

```bash
bun add @popcomputer/web@~1.9.0
```

1.9.0 closes a gap in `auth.signInLimits`: the Rate Limiting binding counted
each IPv6 address alone, and an ISP or a host gives each customer a /64, so
one client could send each guess from another of its addresses and never be
slowed. Check this against yours:

- **Users who share an IPv6 network.** The binding now counts an IPv6 client
  by its first 64 bits, so people on one /64, such as an office, share one
  per-address budget, as people behind one IPv4 address already do. Where a
  provider gives each customer a /48 or a /56, give `auth.signInLimits`
  `ipv6Prefix: 48` or `56`; `ipv6Prefix: 128` counts each address alone, as
  before, and brings the gap back. `setupWeb` refuses one that is not a whole
  number from 1 to 128. [`docs/auth.md`](docs/auth.md) has the limits.

Changes you may notice without acting on them:

- An IPv4 address carried in IPv6, `::ffff:203.0.113.7`, counts as that IPv4
  address, and every spelling of one IPv6 address as one.
- The README and npm's description say what the framework is, and npm's
  homepage is https://web.popcomputer.com.

[CHANGELOG.md](CHANGELOG.md) has the detail of each.

## From 1.9 to 1.10

Install the newest 1.10 release:

```bash
bun add @popcomputer/web@~1.10.0
```

1.10.0 adds `stepsOf(step, { maxLength })` to `@popcomputer/web/fuzz`, the
sequences of steps a property over lasting state runs, and nothing an
application already does stops working. Check this against yours:

- **Fuzz tests that build sequences with `effect/Arbitrary`.** Effect marks
  `Arbitrary` unstable, so a type check that runs the Effect language
  service, as `AGENTS.md` asks, fails on `Arbitrary.array`, `Arbitrary.all`
  and `Arbitrary.map` with TS377136, and `Arbitrary.array` kept sequences to
  two or three steps whatever its `maxLength`. Build them with `stepsOf`,
  as [`docs/fuzzing.md`](docs/fuzzing.md)'s steps over lasting state do: a
  step is a generator, such as `pick(['finish', 'invoice', 'signOff'])`, or
  a record of generated fields.

Changes you may notice without acting on them:

- `textOf(pieces, maxPieces)` gives text of every number of pieces up to
  `maxPieces`, so a property using it sees other text from the same seed,
  and may find a bug it missed.

[CHANGELOG.md](CHANGELOG.md) has the detail of each.

## From 1.10 to 1.11

1.11.0 was never published to npm; 1.12.0 is the first release with its
changes. Install the newest 1.12 release, and make this section's changes
with those of [From 1.11 to 1.12](#from-111-to-112):

```bash
bun add @popcomputer/web@~1.12.0
```

1.11.0 rebuilds the code that runs each request, after a review of the
framework's design from 1.0 to 1.10: a request builds one Effect runtime, a
job runs with setupWeb's services directly, and one place decides each of
the application's settings, which cookies hold a session, what a response
carries beside its body, the records a route loads, and why a response may
not be shared. Check these against yours:

- **A job that needs a request.** `routes.run`, `routes.scheduled` and
  `routes.queue` refuse, at the call, a job that calls `validateRequest`,
  `render`, `json` or a cookie's `set`, with a type error naming
  `requestOnlyServices`. Such a job ran against a stand-in request:
  `validateRequest` found nothing, and `render` and `json` built a response
  no one received. Pass what the job needs as its input, from the route
  that sends it, and return a value, as
  [`docs/background.md`](docs/background.md) shows.
- **A job that relied on middleware.** A job no longer runs as a request
  to a hidden route, so it passes through none of the HTTP middleware,
  setupWeb's `middleware` included. Give what a job needs from middleware
  as a layer, with `routes.provide(layer)`, which its builder's jobs run
  with.
- **`auth.signInLimits` with a MySQL table.** setupWeb refuses it at
  startup, where every password sign-in answered 500: each sign-in is
  counted in one `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`, which
  Drizzle's MySQL builder lacks. Keep Better Auth's `rateLimit` table in
  Postgres or SQLite, or leave the limits out.
- **Verify-email actions copied from `docs/auth.md`.** Copy them again:
  they answer a JSON client that fetches the link's page without its
  token, or posts one that expired, with the validation failure, a 422,
  where they sent it to sign in. A page visit lands on sign-in as before.
- **Fuzz tests.** `fuzzRequest` reaches the application's actions, with
  each page's forms and fields, and `brokenPromises` checks more rules,
  such as a redirect to another site the request named, and reports a
  defect no answer shows. A fuzz test may find a bug it missed.

Changes you may notice without acting on them:

- One rule decides which cookies hold a session: Better Auth's under any
  `cookiePrefix`, and the name `auth.sessionCookie` gives, each also under
  `__Secure-` and `__Host-`. A request carrying a `__Host-` session cookie,
  or one under another `cookiePrefix`, is someone's own to every cache,
  and its default `Cache-Control` is `no-store`. With `auth.sessionCookie`
  set, the session lookup asks Better Auth for a request carrying Better
  Auth's own session token too.
- When Better Auth's sign-out expires no cookie, `betterAuthLogoutAction`
  expires every session cookie the request sent, `auth.sessionCookie`'s
  name, and each name's `__Host-` form.
- The page cache and a route's developer warnings decide development by
  `errors.envKey` and `errors.devValue`, as the error page does.
- On a stack composed by hand, a route writes the cookies and headers its
  action queued without `web()`, and a malformed path parameter, such as
  `/projects/abc` for an integer id, answers the framework's 404 rather
  than Hono's plain one.
- A failed record lookup, or a failed statement of the sign-in limits,
  reaches the error observer as a `DatabaseError` with its span.
- `webContext(c)`'s `signedIn`, `readRequestState`, `runtime`,
  `errorBoundary`, `signInPath`, `homePath`, `bodyLimit`, `schema`,
  `bindings` and `sessionCookies`, and the page cache's `dynamic`, are
  deprecated: each still holds what it did, and 2.0 removes them.

[CHANGELOG.md](CHANGELOG.md) has the detail of each.

## From 1.11 to 1.12

Install the newest 1.12 release:

```bash
bun add @popcomputer/web@~1.12.0
```

1.12.0 keeps each route's facts as data: the route table holds every fact a
registration states, an action can declare its input, and the fuzz harness
and `routes.access()` read the table. It also reads vars and secrets through
their schemas, declares a queue once for its sender and its consumer, loads
a route's nested records in one round trip on D1, and checks where a failure
sends the visitor. Check these against yours:

- **A `redirectTo` to another scheme.** A failed form's `redirectTo`, from
  `validateRequest(Schema, { redirectTo })`, and a guests' page's, from
  `createGuestLayer(allow, redirectTo)`, lead to a path or an `http:` or
  `https:` URL, as a redirect does. Any other scheme, such as `javascript:`
  or `mailto:`, answers 500 as a defect the error observer sees, where it
  was sent as `Location`.
- **An endpoint given a `form` option.** `routes.endpoint(action, options)`
  no longer takes one: an endpoint answers a failed form with a 422, so the
  option never did anything. Remove it.
- **A test that compares `routes.toJson()` whole.** Each row has the route
  table's other columns now: `routePath`, `models`, `answers`, `cache`,
  `pageCache`, `purges`, `visitors`, `guards`, `middleware`, and `form`,
  `endpoint` and `input` where a route has them. Compare the columns the
  test is about, or add the new ones.
- **Code that matches every `AppError` tag.** `QueueSendError` joins
  `AppError`, so an exhaustive `Match.valueTags` or `Effect.catchTags`
  over it in the application's own code needs its case.

Changes you may notice without acting on them:

- A route whose path names nested records, such as
  `/orgs/{organization:slug}/projects/{project}`, loads them in one round
  trip on D1 and libsql, and sends their lookups together on other
  databases, where they went one after another. The answers are the same,
  in the same order.
- `RouteRegistry.register` returns the row it registered, frozen, and
  `routes.getRegistry().all()` gives frozen rows.
- `no-validation-in-endpoint` no longer reports `json` or `validateRequest`
  in the handler of `action(form(Schema), handler)`, which is no endpoint,
  and `prefer-checked-config` names `env.config.NAME`.
- From 1.12.1, `betterAuthLogoutAction` answers a JSON client with a 204
  that expires the session cookies, where it redirected it to
  `redirectTo`; a browser and an Inertia visit still get the 303. A test
  that signs out as a JSON client sees the 204.

What to adopt, none of it required:

- **An action's input as its first argument.** `action(form(UpdateProject),
  (input) => Effect.gen(...))` in place of `validateRequest` at the top of
  its body: the route table records the schema, and the fuzz harness
  generates the form. The input is read after the route's layers and before
  the handler, so a form that fails shows its errors before a `bound()` or
  an `authorize()` in the handler runs. `form(Schema, { page })` names the
  page the form is on, in place of the route's `form` option. On an action
  that reads no input the option stays where it answers `invalid()`, whose
  errors go back to that page, and does nothing where it never fails a form.
  A member without the role an action's `can(...)` asks now sees a bad
  form's field errors before the 403. Keep
  `validateRequest` where its options depend on what the action loaded, or
  where the action answers its failure itself.
- **Vars and secrets through their schemas.** `yield* env.config.NAME`, from
  `src/env.ts`, in place of `config.string('NAME')`: a number reads as a
  number, a secret as `Redacted`, an optional one as an `Option`.
- **A queue declared once.** `queue('REMINDERS', Schema)` in
  `src/queues.ts`, sent through with `yield* reminders.send(message)` and
  consumed with `routes.queue(reminders, handle)`; `testQueue()` is the
  binding in a test. Moving a send that went through the binding by hand
  changes three things: a send the queue refuses fails with
  `QueueSendError`, which answers 503 unless the action catches it, where
  the application's own handling answered before; the binding's type no
  longer needs the message's, so a plain `Queue` will do; and
  `testQueue().sent()` gives the JSON bodies as `unknown`, which a test
  decodes with the declaration's `schema` when it reads their fields.
- **Fuzz tests from the route table.** Give `fuzzRequest` the application's
  `routes` and drop the forms the test wrote by hand, and give
  `strangerWrites` `ownership(routes, 'projects')`. A rule that compares a
  refusal with the same request naming a missing record swaps the record in
  the query and the fields too, not only the path: once validation runs
  first, a twin whose route parameter and field disagree fails validation
  whatever the database holds.
- **Who reaches each route.** `routes.access()` lists, for each route, what
  a signed-out visitor, the owner of its records and another member get.

[CHANGELOG.md](CHANGELOG.md) has the detail of each.

## From 1.12 to 1.13

Install the newest 1.13 release, with Better Auth 1.7.16 as the Better Auth
list below says, since `bun add` does not warn about a peer left below its
range:

```bash
bun add @popcomputer/web@~1.13.0
bun add 'better-auth@>=1.7.16 <1.8.0'   # if you use Better Auth
```

1.13.0 adds to what an application's tests and its coding agent check with:
sessions of fuzzed requests against one database, and `popweb-mutate`,
which plants small bugs in the lines a change touches. It changes nothing in
an application's own code. Check these against your tests:

- **A fuzz test over sequences, from its fixed seed.** `stepsOf` holds a
  sequence's steps in the opposite order to 1.12's, so a lifecycle test sees
  other sequences from the same seed, and may find a failure it missed.
  `fuzz` shrinks a failure through up to 1,000 candidates, where it stopped
  at 100, and stops with a quarter of `fuzzTimeout` left, saying so.
- **A form in `fuzzRequest`'s `forms` with a field that holds `{name}`.** The
  braces name a placeholder now, as in the path: `note={note}` takes the
  values `params` gives `note`.

From 1.13.2, an application that uses Better Auth upgrades it:

- **Better Auth must be 1.7.16 or a later 1.7.x,** the release with the
  fixes for Better Auth's twelve
  [security advisories of 3 November 2026](https://better-auth.com/blog/security-release-2026-11-03).
  Install it with each `@better-auth/*` package the application names at the
  same version, naming each: `bun add 'better-auth@>=1.7.16 <1.8.0'
  '@better-auth/mcp@>=1.7.16 <1.8.0'` for one with the MCP plugin. The
  upgrade leaves the rows written before it as they are, so check those that
  apply to you:
  - With the phone-number plugin, clear the numbers nobody verified,
    `UPDATE "user" SET "phoneNumber" = NULL WHERE "phoneNumber" IS NOT NULL AND "phoneNumberVerified" IS NOT TRUE`
    (use your table's names); their members add them again, signed in.
  - With the organization plugin, where a role other than the owner's
    invites, look for invitations and memberships whose `role` changes when
    trimmed, such as `' owner'`, and review the owners their members
    invited. Do not trim them in place: `admin, owner` trimmed is an owner.
  - With `@better-auth/stripe`, look for a `stripeCustomerId` more than one
    user holds, and, where only organizations are billed, for any user that
    holds one: 1.7.16 still writes a user's email onto the customer their
    row names at each update, so compare each with the customer's
    `metadata.userId` and clear those that are not the user's.
  - With MySQL and `advanced.database.generateId: "serial"`, a sign-in could
    receive another request's session: revoke every session after the
    upgrade.
  - With `secondaryStorage`, a session could escape a revoke-all or a ban
    made before the upgrade: revoke those users' sessions again.
  - With the email OTP plugin's `changeEmail`, a code requested from one
    account could verify an address on another: review the addresses its
    changes verified.
  - With the admin plugin and access control of your own, grant the new
    `user:set-phone` permission to the roles that change phone numbers.
  - With `@better-auth/expo` or `@better-auth/electron` on the server,
    deploy 1.7.16 first and then rotate the auth secret, since the old
    endpoints sign with, or leak, whatever secret they hold; with Electron,
    rotate each social provider's client secret too. Look in the Worker's
    logs for requests to `/expo-authorization-proxy`. A new secret signs
    everyone out, and the anonymous plugin's guests lose their accounts.
    The jwt plugin, which `@better-auth/mcp` uses, encrypts its keys with
    the secret, so its tokens fail to sign until you delete the `jwks` rows
    and MCP clients sign in again. Or rotate with Better Auth's versioned
    `secrets: [{ version: 1, value: newSecret }]` (or `BETTER_AUTH_SECRETS`),
    keeping the old value as `secret`, which then only decrypts.
  - With a wildcard in `trustedOrigins`, such as `https://*.example.com` or
    `myapp://*`, check the origins it should admit still pass: 1.7.16 matches
    a wildcard by the URL's parsed scheme, host and path, refuses a URL with
    userinfo, and lets a host of digits, dots and wildcards, such as
    `192.168.*.*`, admit only IPv4 addresses.
  - With an OAuth provider that sends `email_verified` as a string and lets
    its users keep an unverified address (Amazon Cognito's user info),
    `genericOAuth` with a provider that has a JWKS endpoint, or Zoom, review
    the accounts it created or linked: Better Auth marked an address
    verified when the claim said `"false"`.
  - A change-email link or email-OTP change code sent before the upgrade
    no longer works: the member asks again.

Changes you may notice without acting on them:

- From 1.13.1, every answer waits until the request's body has ended, up to
  100 MiB, so an upload behind a proxy such as portless reads its answer,
  a 404 or a 413 among them, instead of a closed connection. A size message
  counts a megabyte as 1,000,000 bytes: `bodyLimit: 10_100_000` reads "send
  at most 10.1 MB", where it read 9.6, so a test of that message changes.
- From 1.13.1, `testEnv` returns each binding it was given with its type, so
  a test reads `env.DB` where it read `env.DB?.`, and `secret()` and
  `variable()` without a schema read as a string through `env.config`,
  where they read as `unknown`. A test helper whose parameter defaults to
  one `testEnv(...)`, `env = production`, takes that env's narrower type and
  refuses the others: type it `env: TestBindings = production`.
- From 1.13.1, `sendFuzzRequest` sends each request from a client address
  of its own, so a per-client limit no longer carries from one case to the
  next; and `file()` takes an `ArrayBuffer`, and `FormErrors` has `form`.
- The agent's command hook, `popweb-fence hook`, reads each script once on
  the way to a command, and reads a placeholder in a program's string as
  `git`, `commit` or `-n` only where the string names one of them or
  `core.hooksPath`. It refused scripts whose messages start with a
  placeholder, as the template's `bun run db:execute` does, and took
  minutes over one whose messages name its own command.
- `leaks` takes canaries for some of the people.

What to adopt, none of it required:

- **`popweb-mutate`.** `bunx popweb-mutate` plants small bugs in the `src/`
  lines changed since `HEAD`, a flipped comparison or an Effect that
  recovers from one of its own errors, and lists each one no test catches.
  It needs TypeScript 7, the new optional peer `typescript >=7.0.0 <8.0.0`,
  as [Mutation testing](docs/mutation.md) explains.
- **`fuzzSession` and `startFuzzSession`.** They send sequences of
  generated requests to one database, each step naming records earlier
  steps created, as [Fuzzing sessions](docs/fuzz-sessions.md) shows.
- **The fence.** The template now commits its commit gate, which
  `bun install` installs, the agent's hooks, `lint-debt.json` and the
  Effect language service in the type check; [The agent
  fence](docs/agent-fence.md) sets each up in an application of your own.

## From 1.13 to 1.14

Install the newest 1.14 release:

```bash
bun add @popcomputer/web@~1.14.0
```

1.14.0 fixes two security bugs. One can need a change, so check this first:

- **A statement that may fail inside `dbTransaction`, on Postgres.** Postgres
  aborts a transaction when a statement fails, so an Effect that caught a
  `DatabaseConstraintViolation` there and went on returned success with every
  write gone. The transaction now fails with a `DatabaseError` instead, which
  answers 500. Search for `catchTag` inside `dbTransaction`, and put each
  statement it covers in a nested `dbTransaction` of its own, which can fail
  alone and leave the rest to commit. SQLite and MySQL behave as they did.

The second needs no change: a partial reload from a visitor a page did not go
to now reloads the page in full, so one person's page no longer stays in the
next person's history in a shared browser.

What else may need a look:

- **`session.cookieCache`.** Each request now asks the session store, so a
  sign-out, a ban or a password reset takes effect at once, and the read the
  cache saved comes back. To keep the saving and accept the delay, set
  `auth.sessionCookieCache: 'trusted'`, as [the session cookie
  cache](docs/session-cookie-cache.md) explains.
- **A flash value waits for a page.** JSON, plain text and a 204 used to drop
  it. If something relied on that, the value now shows on the next page.
- **`errors.form` on a very large form.** A failed form too large for the
  flash cookie keeps the field errors that fit, and adds a form error saying
  the rest could not be shown. Show it if your pages show form errors.
- **`render` can answer a 409.** An action that changes the `Response` a
  `render` returned may be handed the 409 of a partial reload from another
  visitor.
- **A wrapper around Better Auth.** If `auth.client` returns one, such as one
  that loads it on first use, forward Better Auth's `$context` from it, or
  return the instance, or a visitor's sign-up or update-user through
  `betterAuthHandler` answers 500.
- **Pages the default page cache now keeps.** With `auth.signInLimits`, or a
  `database` factory that reads Hyperdrive's connection string, public pages
  are cached for the first time. Give a page that reads an external `fetch()`
  or the current time `cache: 'private'`. A test that held a page calling
  `testRateLimiter()` to `MISS` then `HIT` was passing on the double: that page
  answers `DYNAMIC`, as it does in production.

## From 1.14 to 1.15

Install the newest 1.15 release:

```bash
bun add @popcomputer/web@~1.15.0
```

1.15.0 fixes three security bugs, which need no change: the default page
cache no longer keeps a page streamed with one visitor's data for the next, a
`guarded` binding that no guard decided stops the action, and a route builder
whose result was dropped is refused. That last fix, and others that make a
silent mistake fail where it is made, can stop an application that seemed to
work, so check these first:

- **A route builder written as a statement.** `routes.provide(RequireAuthLayer)`,
  `.middleware(...)`, `.prefix(...)` or `.jsonApi()` on a line of its own
  returns a builder nothing registers on, so the routes after it went without
  what it adds. The first request now answers a configuration error naming the
  call. Register on what it returns, or keep it in a `const` and register on
  that. The `no-dropped-route-builder` lint rule reports each at its line.
- **Configuration refused when the application starts.** `setupWeb` refuses a
  second call on one app, and an app with routes registered before it.
  `routeBinding` refuses a schema `.mapFields(...)` built, which names no
  table, and an `ownedBy` binding when `auth.session` is wrapped in another
  schema that hides its table. `prefixMiddleware` after a route under its
  prefix, and a route registered after the first request, are refused. Each
  error names the fix.
- **A `guarded` binding with no guard.** A route whose path names one answers
  500 until a `guard(...)` that reads it is provided, as
  [Guards and roles](docs/guards.md) shows.

What else may need a look:

- **Password sign-up.** Copy `docs/auth.md`'s `createAuth`: its
  `emailVerification.sendOnSignIn` and `emailAndPassword.onExistingUserSignUp`
  send an address not yet proven a new link, as
  [Proving an address](docs/proving-addresses.md) explains. A password sign-in
  that `auth.signInLimits` counts is refused inside `dbTransaction`: call
  Better Auth before the transaction or after it.
- **`background()` in tests.** Without an execution context, the work now runs
  after the response, as it does in a Worker, and `app.request` resolves once
  it has settled. A cookie, header or flash value it writes is refused: set it
  in the action.
- **A body limit raised with `validateRequest`.** A route's limit is the one
  its action's `form(Schema, { bodyLimit })` declares, whoever reads the body
  first; `validateRequest`'s raises it only when its read comes first. Declare
  it on the form.
- **Queues.** A message is acknowledged once the background work it started
  has settled, and each retry is logged once.
- **Tests.** `testBrowser` keeps cookies as a browser does, by name and path
  until their `Max-Age` passes: drop one with `browser.clearCookie(name)`.
  `settle` moves the clock once no sleep has started or ended for 50
  milliseconds. The OAuth stand-in spends a code on every exchange, and the
  fuzz session model counts only the steps that succeeded.
- **The agent fence.** The command hook asks more often: before `git pull`,
  `merge`, `rebase`, `cherry-pick`, `revert` and `am`, settings given by
  `git -c` or `GIT_CONFIG_*`, what it cannot read, and code that can start a
  process. A new `ignore` entry in `lint-debt.json` takes
  `popweb-fence debt --update --allow-increase`. The package now depends on
  `web-tree-sitter` and `oxc-parser`, neither of which compiles on install.

## From 1.15 to 1.16

Install the newest 1.16 release:

```bash
bun add @popcomputer/web@~1.16.0
```

1.16.0 adds `testD1`'s `reusable()`, one D1 database for the cases of a
`fuzz` property to share, and fixes what was found since 1.15.0. Three of
the fixes need no change: a sign-up for a member's address no longer deletes
the member when Better Auth answers it 500, a signed cookie with a `maxAge`
signs its expiry with its value, and a browser whose User-Agent names a
command-line or AI client gets pages again. Two can fail a commit gate that
passed on 1.15, so check these first:

- **A setting that weakens a protection.** `webLint()` turns
  `explain-security-loosening` on as an error, where it was a warning
  `bunx oxlint` passed, so the gate fails each such setting nobody
  acknowledged: `public: true` on a route binding, a `settable` list,
  `allowedOrigins`, a `bodyLimit` over 1 MiB and the others
  [Lint rules](docs/lint-rules.md) lists. Run `bunx oxlint`, and above each
  one the application means, say why:
  `// oxlint-disable-next-line popcomputer-web/explain-security-loosening -- <reason>`.
  Each comment counts as debt, which `popweb-fence debt --check` holds to the
  ledger, so the owner records them with
  `bunx popweb-fence debt --update --allow-increase`. Or keep the rule a
  warning, `webLint({ 'explain-security-loosening': 'warn' })` in
  `oxlint.config.ts`, which loosens the fence and is the owner's to decide.
- **A debt ledger raised before the upgrade.** `popweb-fence debt --check`
  takes a raised `lint-debt.json` only with the mark
  `--update --allow-increase` now leaves in `.git/popweb-fence/`. A ledger
  raised on 1.15 and not yet committed needs it again:
  `bunx popweb-fence debt --update --allow-increase`.

What else may need a look:

- **A fuzz property on D1.** Its cases can share one database, emptied in
  one round trip as each starts:
  `const { database, empty } = await databases.reusable()`, then
  `await empty()` before a case seeds, as
  [A database for tests](docs/test-database.md#one-d1-database-for-a-propertys-cases)
  shows. A property that kept a database from `fresh()`, asked for inside a
  case, for its later cases, as `shared ??= await databases.fresh()` does,
  takes it from `reusable()`: one from `fresh()` is finished when its case
  ends, so its Miniflare can stop under the cases after it. A database for
  each case still works, and
  [Long fuzz runs](docs/fuzz-runs.md#on-d1) says when it is the one to use.
  On PGlite the docs' examples share one database too, with
  `docs/test-database.md`'s `reusableDatabase()`: starting PGlite took about
  234 ms a case, against 9 ms to empty every table and seed it again.
- **A test that hands a job a Workers execution context.** Each Workers
  Cache purge is repeated once, ten seconds after it succeeds, in the
  background, and `routes.run`, `routes.scheduled` and `routes.queue` wait
  for the background work a job starts. A test whose context has
  `cache.purge` waits for it too: give the job the test clock,
  `testEnv(time.layer, testBindings)`, and run it through `time.settle`, as
  `await time.settle(routes.scheduled(job)(event, env, ctx))`.
- **A flash before a redirect to no page.** A failed form's errors and flash
  values go to the page their redirect leads to, and a page at another
  address takes none of them. An application that flashes before
  redirecting to a path no page of its own renders, such as a static file,
  sees the flash end with its minute instead of on the page after: where it
  should show, redirect to a page.
- **`cacheSet` given a value.** In a route or a job it stores nothing once
  one of its tags was purged, or its key invalidated, since the request or
  job began, where it stored the value as current. So an action that purges
  a record's tag and then stores a value under it stores nothing. Give
  `cacheSet` the Effect that reads the value,
  `cacheSet(key, effect, Schema, { ttl, tags })`, which stores what it reads
  after the purge, as [The data cache](docs/data-cache.md) shows.
- **Workers Cache purges.** The repeat doubles the purge calls a write
  makes, and a job that purges ends ten seconds later. A purge the API
  refuses or fails is tried twice more, after 200 and 400 ms, before it
  fails the work.
- **A signed cookie an earlier release wrote.** A copy of its value kept
  past its `maxAge` still reads, as it did, since its expiry was not signed
  with it. Changing the cookie's secret, the owner's step, ends those.
- **The agent fence.** The command hook asks more often: before a
  `git merge --no-commit` that may fast-forward, which `--no-ff` rules out;
  a `git cherry-pick` or `git revert` given `--commit` after `-n`; an option
  of theirs it does not know; a branch moved to commits the gate may never
  have checked, by `git reset` to a commit other than HEAD's own,
  `update-ref`, `branch -f`, `-M` or `-C`, `switch -C` or `checkout -B`;
  `HOME` or `XDG_CONFIG_HOME` pointing git at another global config; and a
  program it does not know given a command the hook would not allow on its
  own, in its arguments or whole as one argument, as
  `op run -- wrangler deploy` and `tmux new 'cd app && wrangler deploy'`
  are.
- **`popweb-mutate` and a test that runs `src/` in another process.** Name
  the test in `package.json`,
  `"popweb-mutate": { "reachedBy": { "<glob of src/ files>": ["<test file>"] } }`,
  and it runs against every mutant of the files the glob matches, which
  were reported as survivors no test reaches, as
  [Mutation testing](docs/mutation.md) explains.

## From 1.16 to 1.17

Install the newest 1.17 release:

```bash
bun add @popcomputer/web@~1.17.0
```

1.17.0 makes test runs faster by default, and needs no change to pass. What
may need a look:

- **A test that keeps a D1 database past its end.** `testD1`'s `fresh()`
  hands a later `fresh()` the database of a test or `fuzz` case that has
  ended, emptied, once four others wait behind it. A test that reads a
  database another test asked for, or work a test leaves running that a
  later test reads, now sees it emptied, or written by another test. Keep
  each database to the test that asked for it, or give the pool
  `testD1({ migrations, reuse: false })`, which keeps each to one test or
  case as 1.16 did. A pool whose migrations insert rows reuses none, and a
  database whose schema a test changed is not handed out again.
- **`popweb-mutate --fail-under`.** The score leaves out the mutants on
  lines no test reaches, which the report lists apart as line ranges, so a
  run that fell short for those lines alone now passes. Read the report's
  `not scored:` line for them.
- **`popweb-mutate --workers`.** It now counts the machine's test runs, other
  runs' included: each takes a turn in `popweb-mutate.slots` in the
  temporary directory, so a run beside another waits rather than both
  crashing their mutants for memory.
- **The application's own `AGENTS.md`.** The package's now asks for
  `popweb-mutate` and long fuzz runs only when the owner does, not before
  every finish, since each takes minutes. An application whose `AGENTS.md`
  copied the old steps may do the same.

## From 1.17 to 1.18

Install the newest 1.18 release:

```bash
bun add @popcomputer/web@~1.18.0
```

1.18.0 needs no change to pass. What you can now simplify or speed up:

- **Migration-seeded D1 tables.** `testD1`'s `fresh()` now reuses databases
  even when migrations insert seed rows (restoring exact rows, SQLite types,
  `rowid`s, and `sqlite_sequence` in the same reset batch), and drops only
  triggers that can fire during resets. An application that kept a custom
  pooling wrapper around `testD1({ migrations, reuse: false })` for seeded
  tables can go back to `testD1({ migrations })`.
- **One-round-trip fuzz resets.** Pass prepared seed statements directly to
  `await empty(seedRows)` on `databases.reusable()` to empty and seed in one
  `workerd` batch and transaction instead of two.
- **Parallel commit gate.** Point `.githooks/pre-commit` and `package.json`'s
  `check` script at `bunx popweb-fence gate` to run `tsc --noEmit`, `oxlint`,
  `popweb-fence debt --check`, and sharded `bun test` in parallel with
  `bunfig.toml`'s timeout, cached per-file weights, and machine-wide worker
  slots.

## From 1.18 to 1.19

Install the newest 1.19 release:

```bash
bun add @popcomputer/web@~1.19.0
```

1.19.0 is additive: the package's own code needs no change to existing
applications. One change is in code an application copied from the
documentation:

- **Password sign-up copied from `docs/auth.md`.** The `createAuth` the
  documentation showed let whoever registered someone else's address first
  keep the account: the emailed link proved the address for whatever password
  the account held, so an owner who followed it proved a stranger's password.
  Installing 1.19.0 does not change an application's copy. Add
  `src/proving-addresses.ts` from
  [The hooks that prove an address](docs/address-hooks.md), give `createAuth`
  its `password`, `onExistingUserSignUp` and `beforeEmailVerification`, and
  replace the verify-email action and page with those in
  [Proving an address](docs/proving-addresses.md), which post the sign-up's
  password with the link's token. The CHANGELOG's Security entry for 1.19.0
  lists each step.

What you can now declare:

- **Host-bound secrets and outbound hosts.** `secret(schema, options)` in
  `@popcomputer/web/env` accepts `{ hosts, description, allowQueryParam, allowBody }`,
  `variable(schema, options)` accepts `{ description }`, and `setupWeb` accepts
  `outbound: { hosts }`, each validated and normalized with `validateEnvHosts`
  (exact DNS hostnames like `'api.stripe.com'` or single-label wildcards like
  `'*.stripe.com'`; rejecting schemes, ports, paths, IP literals, single-label
  suffixes, and local, internal or platform domains). Inside a hosted isolate
  carrying `POPCOMPUTER_OBSERVER`, `setupWeb` and `env.config` accept proxy
  handles matching `PROXY_HANDLE_PATTERN` in place of plaintext for host-bound
  secrets, while `checkEnv(env, values)` outside an isolate stays strict unless
  `{ acceptProxyHandles: true }` is passed. See [Vars and secrets](docs/env.md)
  and [Quick start](docs/setup.md).
- **Application declarations and `web.toJson()`.** `web.toJson()` exports
  declared `env` entries (including `description`, `hosts`, `allowQueryParam`,
  and `allowBody`), `outbound.hosts`, `mail`, `ai`, Drizzle `tables`, `queues`,
  named `schedules`, `auth`, `workflows`, and `routes`. See
  [The application as JSON](docs/application-json.md).
- **Declared mail, AI tasks, persisted workflows, and named schedules.**
  `defineMail`/`mail`, `defineAi`/`task`, `sensitive(...)`,
  `workflowSpec`/`implementWorkflow`/`routes.workflow`/`routes.workflowHandler`,
  and named `routes.scheduled({ name: { cron, run } })` are available alongside
  existing actions and cron callbacks. See [Mail](docs/mail.md),
  [AI tasks](docs/ai.md), and [Workflows](docs/workflows.md).
- **`prefixMiddleware(...)` on the prefix root.** `prefixMiddleware('/api', ...)`
  now registers `/api/*` once rather than both `/api` and `/api/*`, so a
  handler runs once on `/api` itself.

## From 1.19 to 1.20

Install the newest 1.20 release:

```bash
bun add @popcomputer/web@~1.20.0
```

1.20.0 is strictly additive and needs no change to existing applications:

- **Optional request and foreign-record observer hooks.** `PopcomputerObserverBinding`
  adds optional `requestCompleted?(event: PopcomputerRequestObservedEvent)` and
  `observeForeignRecord?(event: PopcomputerForeignRecordEvent)` hooks alongside
  `RefusalKind`. Standalone applications without those hooks incur zero extra
  queries, zero input hashing, and no behavioral changes.
- **Route sensitivity metadata.** `EffectRouteOptions` accepts optional
  `sensitive?: boolean`, emitted in `web.toJson().routes[].sensitive` only when
  `true` and included on `requestCompleted` events.
- **Sign-in rate-limit attribution.** `AuthRateLimitError` adds optional
  `limitedBy?: 'address' | 'account'`, populated by `auth.signInLimits` so
  observers can distinguish address limits from account cooldowns.

## From 1.20 to 1.21

Install the newest 1.21 release:

```bash
bun add @popcomputer/web@~1.21.0
```

1.21.0 is strictly additive and needs no change to existing applications:

- **Source-conflict refusal kind.** `RefusalKind` adds `'source_conflict'`,
  emitted by `refusalOfError` when `ValidationError.code` is
  `ErrorCodes.VAL_006_SOURCE_CONFLICT` (conflicting values across route
  params, query string, and body).
- **Custom session cookie list in `web.toJson()`.** `WebAuthOptions.sessionCookie`
  accepts `string | readonly string[]`, and `web.toJson().auth.sessionCookies`
  exports the normalized non-empty cookie names when declared.
- **Typed route parameter formats in `web.toJson()`.** `web.toJson().routes[].paramFormats`
  records strict `'uuid'` and `'int'` wire formats inferred from bound Drizzle
  columns (`paramFormatOfColumn`) or explicit route `params` schemas (where
  explicit schemas take precedence), omitting text/slug parameters and empty maps.
- **Wildcard route indicator in `web.toJson()`.** `web.toJson().hasWildcardRoutes`
  is emitted as `true` when non-Better-Auth catch-all or wildcard routes are
  registered (`method === 'all'` or `*` in path), excluding Better Auth's
  `/api/auth/*` mount.

## From 1.21 to 1.22

Install the newest 1.22 release:

```bash
bun add @popcomputer/web@~1.22.0
```

1.22.0 is strictly additive and needs no change to existing applications:

- **HTML email.** A kind declared with `mail(...)` may give `html` beside
  `subject` and `text`, which the send passes to the mail binding, and
  `testMailbox()`'s `sent()` keeps as `html`. A kind without it sends as
  before, with no `html` field. The application escapes the values it puts in
  it, as [Mail](docs/mail.md#html) shows.

## From 1.22 to 1.23

Install the newest 1.23 release:

```bash
bun add @popcomputer/web@~1.23.0
```

1.23.0 is strictly additive and needs no change to existing applications:

- **Optional error and product-event observer hooks.** `PopcomputerObserverBinding`
  adds optional `errorObserved?(event: PopcomputerErrorObservedEvent)` and
  `eventTracked?(event: PopcomputerProductEventObserved)` hooks. `observeEffectErrorEvent`
  and `observeOrLog` forward defects, 5xx failures, `database`/`configuration`/`service`/`internal`
  structured errors, unhandled background/workflow errors, and `reportEffectError` calls
  with bounded stacks and sanitized metadata, while skipping routine 4xx responses.
- **Typed custom product events.** `defineEvents` and `event` in `@popcomputer/web/effect`
  declare custom product events (`events.track.<name>(input)` requiring only
  `BindingsService`, stripping `sensitive(...)` and `Redacted` fields, and
  exporting `WebEventJson` in `web.toJson().events`), documented in
  [Product events](docs/events.md).
- **Testing helpers.** `testObserver()` records `errors()` and `events()`, and
  `testEvents()` provides a focused `POPCOMPUTER_OBSERVER` binding for custom events.

## From 1.23 to 1.24

Install the newest 1.24 release:

```bash
bun add @popcomputer/web@~1.24.0
```

1.24.0 is additive: an application without setupWeb's `ssr` draws every page
in the browser, as before. Each first-load page document now carries an
`X-Popweb-Render` header, and the route table a `ssr` column.

- **Server rendering.** To have pages guests reach arrive as HTML that
  crawlers read, move the options your `createInertiaApp` takes into a module
  both sides import, give setupWeb `ssr: serverRenderer(options)`, and hydrate
  in the browser where the root element says `data-server-rendered`, as
  [Server rendering](docs/server-rendering.md) shows. Name that module
  something other than `src/inertia.tsx`, which would hide `src/inertia.d.ts`.
  Signed-in pages behind `RequireAuthLayer` stay in the browser; a page behind
  a guard of your own is drawn on the server unless its route says
  `ssr: false`.
- **A new lint rule.** `no-browser-globals-in-render` reports a page or
  component reading `window`, `document`, `localStorage`, `sessionStorage`,
  `navigator` or `matchMedia` at its module's top level or in a component's
  body, which fails on the server. It is on with the rest of `webLint()`: move
  each read into a `useEffect` or a handler, or check `typeof window` first.
- **Testing.** `readDocument(response)` reads a first load's render mode and
  the text a crawler sees.

## From 1.24 to 1.25

Install the newest 1.25 release:

```bash
bun add @popcomputer/web@~1.25.0
```

1.25.0 is strictly additive and needs no change to existing applications:

- **Scheduled job isolation and shared preparation.** Named entries on
  `routes.scheduled` that share a cron prepare database and platform layers
  once per tick, isolate each job's errors into an `AggregateError` at the
  end of the tick so remaining jobs still run, and accept optional `timeoutMs`.
- **Query-string allowlist for page cache.** `pageCache` accepts optional
  `cacheQueryAllowlist` (also configurable on `setupWeb`) and skips caching
  responses for unallowlisted query strings.
- **Database disposal and sign-in sweep hardening (1.25.1).** `setupWeb`
  supports `disposeDatabase` (falling back to `Symbol.asyncDispose`) once
  active streams and background work finish, `sweepSignInFailures` deletes
  expired rows in bounded batches (`sweepSignInFailuresWithOptions`),
  `endpoint` accepts `bodyLimit`, and string params/validators reject null
  bytes (`\0`).

## From 1.25 to 1.26

Install the newest 1.26 release:

```bash
bun add @popcomputer/web@^1.26.0
```

1.26.0 is additive and needs no change to existing applications:

- **Audit CLI and analyzers.** `@popcomputer/web/audit` and the `popweb-audit`
  binary add Effect service-composition auditing, UI class/CSS/token auditors,
  error-grouping replay, MCP tool token measurement, env/secret drift checks,
  and Oxlint burndown ratchets.
- **Composable Oxlint presets.** `@popcomputer/web/lint` adds `antiSlopLint`,
  `testSlopLint`, `effectStrictLint`, `uiCraftLint`, `composeLint`, and
  per-file ratchet helpers alongside the corresponding subpath plugins.
- **Structured observer logging.** When `POPCOMPUTER_OBSERVER.logObserved` is
  bound, Effect logs across routes, jobs, scheduled triggers, queues, and
  workflows bridge to it automatically (`testObserver().logs()` in tests).
- **Compatibility and hardening fixes.** Fixes module-load compatibility with
  `effect >= 4.0.7` (`ErrorResponse` headers record), defers `cacheInvalidate`
  and `cacheInvalidatePrefix` until transaction commit, preserves internal cache
  metadata keys on prefix invalidation, handles `Sec-Purpose` prefetches and
  `testClock()` in flash cookies, matches `Accept`/`Content-Type` headers
  case-insensitively, and tightens `Authorization` origin-check exemptions and
  percent-encoded redirect path checks.

## From 1.26 to 1.27

Install the newest 1.27 release:

```bash
bun add @popcomputer/web@^1.27.5
```

1.27.0 through 1.27.5 are additive and need no change to existing applications:

- **Dynamic platform runtime ABI.** `@popcomputer/web/runtime-abi`, the
  `popweb-build-runtime` CLI, and the updated `@popcomputer/web/vite` plugin
  support building and loading versioned runtime slices.
- **Read-only route builders.** `routes.readOnly()` enforces read-only database
  access at both compile time and runtime and exports `dbAccess` in
  `web.toJson()`.
- **Blood-audited safety and boundary lint rules.** Tightens commit-boundary,
  lifetime, and capability-boundary enforcement across database, cache,
  background tasks, and structural route policies.
- **Mutation kill matrix.** `popweb-mutate --matrix` (with `--tests`,
  `--json`, `"popweb-mutate": { "shared": [...] }`, and `POPWEB_MUTATE_ROOT`)
  reports per-test kills, unique kills, zero-kill tests, and subsumed tests.
- **SSR stylesheets without FOUC (1.27.1).** `reloadWorkerModules()` in
  `@popcomputer/web/vite` automatically injects render-blocking `?direct` dev
  stylesheets into `X-Popweb-Render: server` HTML documents, `vite.hmrHead()`
  removes each `<link>` once Vite injects its HMR `<style data-vite-dev-id>`,
  and `manifestAssets(manifest)` collects entry + transitive chunk CSS and
  `modulePreloads` for `createTemplate(...)`.
- **Tightened default `pageCache` & `@popcomputer/web/verify` (1.27.2–1.27.5).**
  Default `pageCache` stays off for non-GET, JSON, and `RequireAuthLayer`
  (`visitors: 'signed-in'`) routes in both `web.toJson()` and runtime handling,
  and `@popcomputer/web/verify` provides real-framework conformance SUTs,
  auto-seeded DB-resetting `runVerifyCampaign`, `createVerifyBridgeHandler`,
  and zero-config adaptive `interrogateApp` with automatic write-integrity and
  email-recipient probes for `popweb-verify`.

## Tooling after the upgrade

- **`tsconfig.json`** needs the DOM library and JSX for React pages, and
  Cloudflare's types for bindings:

  ```json
  {
    "compilerOptions": {
      "target": "ES2022",
      "module": "ESNext",
      "moduleResolution": "bundler",
      "lib": ["ES2022", "DOM"],
      "jsx": "react-jsx",
      "types": ["bun", "@cloudflare/workers-types"],
      "strict": true,
      "skipLibCheck": true
    }
  }
  ```

- **The framework's lint rules** catch what types cannot see, such as an
  update without a `where`, a transaction that calls the network, or SQL
  built from a string:

  ```bash
  bun add -d oxlint
  ```

  ```ts
  // oxlint.config.ts
  import { defineConfig } from 'oxlint'
  import { webLint } from '@popcomputer/web/lint'

  export default defineConfig(webLint())
  ```

  Give `package.json` `"type": "module"`, or Node warns
  `MODULE_TYPELESS_PACKAGE_JSON` on every lint run.

- **One check command** replaces `popweb check`, with the debt check the
  fence's ledger keeps:

  ```json
  "scripts": {
    "check": "tsc --noEmit && oxlint && bun test && popweb-fence debt --check"
  }
  ```

- **The Effect language service in the type check,** on TypeScript 7, the
  only one `@effect/tsgo` supports. `bun add -d @effect/tsgo`, name
  `@effect/language-service` in `tsconfig.json`'s `plugins`, and patch `tsc`
  on every install with `"prepare": "effect-tsgo patch"`, so an Effect
  neither yielded nor assigned fails `tsc --noEmit`, as
  [`docs/lint-rules.md`](docs/lint-rules.md) shows. On TypeScript 5 the
  patch exits 1, `Unable to discover an installed typescript binary`, so as
  `prepare` it fails every `bun install`: leave the service out until the
  application moves to TypeScript 7.

- **`popweb-mutate`** plants small bugs in the lines a change touches and
  lists each one no test catches; give it a script, `"mutate":
  "popweb-mutate"`, as [`docs/mutation.md`](docs/mutation.md) shows. It
  needs TypeScript 7 too.

- **The agent fence.** [`docs/agent-fence.md`](docs/agent-fence.md) sets up
  a commit gate that runs the type check, the lint rules and the tests, a
  hook that stops an agent skipping it, and a count of the comments that turn
  a rule off, from `@popcomputer/web/fence` and the `popweb-fence` command.

- **Point your agents at the rules.** Have your project's `AGENTS.md` (and
  `CLAUDE.md`) point at `node_modules/@popcomputer/web/AGENTS.md`, which
  matches the installed version. In Claude Code, you can also copy
  `node_modules/@popcomputer/web/skills/popcomputer-web` into
  `.claude/skills/` so the rules load in every session.

## Checklist

- [ ] The peer dependencies are in range, and `@popcomputer/web` is `^1.27.5`.
- [ ] Each item in [From 1.4 to 1.5](#from-14-to-15), [From 1.5 to 1.6](#from-15-to-16), [From 1.6 to 1.7](#from-16-to-17), [From 1.7 to 1.8](#from-17-to-18), [From 1.8 to 1.9](#from-18-to-19), [From 1.9 to 1.10](#from-19-to-110), [From 1.10 to 1.11](#from-110-to-111), [From 1.11 to 1.12](#from-111-to-112), [From 1.12 to 1.13](#from-112-to-113), [From 1.13 to 1.14](#from-113-to-114), [From 1.14 to 1.15](#from-114-to-115), [From 1.15 to 1.16](#from-115-to-116), [From 1.16 to 1.17](#from-116-to-117), [From 1.17 to 1.18](#from-117-to-118), [From 1.18 to 1.19](#from-118-to-119), [From 1.19 to 1.20](#from-119-to-120), [From 1.20 to 1.21](#from-120-to-121), [From 1.21 to 1.22](#from-121-to-122), [From 1.22 to 1.23](#from-122-to-123), [From 1.23 to 1.24](#from-123-to-124), [From 1.24 to 1.25](#from-124-to-125), [From 1.25 to 1.26](#from-125-to-126) and [From 1.26 to 1.27](#from-126-to-127) that applies to your application is done.
- [ ] Password sign-up copied from `docs/auth.md` proves an address with its link and its sign-up's password, as [From 1.18 to 1.19](#from-118-to-119) says.
- [ ] Each route binding says who may load its record: `bunx oxlint` reports no `require-binding-access`.
- [ ] `bunx tsc --noEmit` passes.
- [ ] `bunx oxlint` passes.
- [ ] On TypeScript 7, `tsc` runs the Effect language service, so a floating Effect fails it; with the fence's ledger, `check` ends with `popweb-fence debt --check`, as [Tooling](#tooling-after-the-upgrade) shows.
- [ ] `bun test` passes, with tests on `testEnv`, `signedIn` and `readPage`.
- [ ] No removed names remain. This should print nothing:

  ```bash
  grep -rnE "effectRoutes|effectAuthRoutes|declare module '@popcomputer/web/(effect|react)'|validatedBody|requireAuth|isAuthenticated|asTrusted|__testLayer|TestLayer|effectifyBetterAuth|errorComponent|cache: false|popweb |Honertia|HON_" \
    --include='*.ts' --include='*.tsx' --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.wrangler .
  ```

- [ ] Nothing refers to the old package, including scripts that check for it
  at run time. This should print nothing either:

  ```bash
  grep -rni "honertia" --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.wrangler --exclude-dir=.git .
  ```

- [ ] `.popweb-applied.json` and any `popweb` scripts are gone.
- [ ] You have checked each item in
  [Changes no type error points at](#changes-no-type-error-points-at)
  against your application, especially cross-site writes, uploads,
  framing and the 404 messages a page shows.
- [ ] A preview deploy works before production.

## A worked example

The template, [popcomputer-web-demo](https://github.com/PatrickOgilvie/popcomputer-web-demo),
is an application written the way 1.2 teaches: sign-in and sign-up, records
only their owner sees, a public page, signed-in devices, and tests through
the application on D1. Compare your upgraded code with it, or start a new
application from it:

```bash
bun create PatrickOgilvie/popcomputer-web-demo my-app
```
