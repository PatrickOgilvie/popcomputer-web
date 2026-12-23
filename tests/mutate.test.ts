import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Effect } from 'effect'
import { changedLines, defaultWorkers, findMutants, formatReport, machineSlots, mutate, type Result, score } from '../src/mutate.js'

const fixture = join(import.meta.dir, 'fixtures', 'mutate', 'tiny.ts')
const effectFixture = join(import.meta.dir, 'fixtures', 'mutate', 'effect.ts')
const script = join(import.meta.dir, '..', 'src', 'mutate.ts')

// The fixture's tests, which leave some of its mutants alive on purpose: no
// age of exactly 18, no value of 0, and no plural of more than one.
const TINY_TESTS = `import { expect, test } from 'bun:test'
import { allowed, digits, firstNegative, isAdult, plural } from '../src/tiny'

test('isAdult', () => {
  expect(isAdult(30)).toBe(true)
  expect(isAdult(10)).toBe(false)
})

test('firstNegative', () => {
  expect(firstNegative([3, -2])).toBe(-2)
})

test('allowed', () => {
  expect(allowed('admin', ['admin', 'editor'])).toBe(true)
  expect(() => allowed('guest', ['admin'])).toThrow()
})

test('digits', () => {
  expect(digits(123)).toBe(3)
})

test('plural', () => {
  expect(plural(1)).toBe('one')
})
`

// Two files and one test that reaches both: a's mutant is caught, b's is not.
// The test is in test/, as the template keeps its tests.
const TWO_FILES = {
  'src/a.ts': 'export const ready = true\n',
  'src/b.ts': 'export const positive = (n: number) => n > 0\n',
  'test/b.test.ts': `import { expect, test } from 'bun:test'
import { ready } from '../src/a'
import { positive } from '../src/b'

test('positive', () => {
  expect(ready).toBe(true)
  expect(positive(5)).toBe(true)
  expect(positive(-5)).toBe(false)
})
`,
}

// The Effect fixture's tests, which make take fail only as Missing, and
// takeTwice never.
const SHOP_TESTS = `import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { take, takeTwice } from '../src/shop'

test('take', async () => {
  expect(await Effect.runPromise(take('tea'))).toBe(1)
  expect((await Effect.runPromise(Effect.flip(take('scone'))))._tag).toBe('Missing')
})

test('takeTwice', async () => {
  expect(await Effect.runPromise(takeTwice('tea'))).toBe(1)
})
`

// A script its test runs in a process of its own, as the lint test runs the
// rules in Oxlint's, where Bun's coverage cannot see it: package.json declares
// that the test reaches it. No test checks 100, so line 6's mutant survives.
const SUBPROCESS = {
  'src/check.ts': `export function positive(n: number) {
  return n > 0
}

export function small(n: number) {
  return n < 100
}

if (import.meta.main) {
  const n = Number(process.argv[2])
  process.exit(positive(n) && small(n) ? 0 : 1)
}
`,
  'tests/check.test.ts': `import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'

const check = (n: number) => spawnSync(process.execPath, ['src/check.ts', String(n)]).status

test('check', () => {
  expect(check(5)).toBe(0)
  expect(check(0)).toBe(1)
  expect(check(-5)).toBe(1)
})
`,
  'package.json': JSON.stringify({ 'popweb-mutate': { reachedBy: { 'src/check.ts': ['tests/check.test.ts'] } } }),
}

/** A repository of the given files, by default the fixture as src/tiny.ts and its tests. */
function tinyRepo(files: Record<string, string> = {}, tiny = true): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mutate-test-')))
  mkdirSync(join(root, 'src'))
  mkdirSync(join(root, 'tests'))
  if (tiny) {
    copyFileSync(fixture, join(root, 'src', 'tiny.ts'))
    writeFileSync(join(root, 'tests', 'tiny.test.ts'), TINY_TESTS)
  }
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  spawnSync('git', ['init', '--quiet'], { cwd: root })
  return root
}

const outcome = (result: Result) => `${result.line} ${result.operator} ${result.original} → ${result.replacement}: ${result.status}`

test('findMutants plants each operator at its site, and none in a throw, a template or a type', async () => {
  const mutants = await findMutants(join(import.meta.dir, '..'), ['tests/fixtures/mutate/tiny.ts'])

  expect(mutants.map((mutant) => `${mutant.line} ${mutant.operator} ${mutant.original} → ${mutant.replacement}`)).toEqual([
    '4 boundary >= → >',
    '9 skip-guard value < 0 → false',
    '9 boundary < → <=',
    '15 skip-guard !roles.some((each) => each === role) → false',
    '15 drop-not !roles.some((each) => each === role) → roles.some((each) => each === role)',
    '15 some-every some → every',
    '15 negate-eq === → !==',
    '16 bool true → false',
    '22 bool true → false',
    '25 skip-guard rest === 0 → false',
    '25 negate-eq === → !==',
    '31 skip-guard count > 1 → false',
    '31 boundary > → >=',
    '32 negate-eq === → !==',
  ])
  expect(mutants[0].source).toBe('return age >= 18')
})

test('mutate runs each mutant against the tests that reach it and reports the ones they miss', async () => {
  const root = tinyRepo({
    // It fails with no mutant planted, so its failures say nothing.
    'tests/broken.test.ts': `import { expect, test } from 'bun:test'\nimport { plural } from '../src/tiny'\ntest('broken', () => expect(plural(2)).toBe('many'))\n`,
    // It never loads the fixture, so it never runs.
    'tests/unrelated.test.ts': `import { expect, test } from 'bun:test'\ntest('unrelated', () => expect(1).toBe(1))\n`,
  })

  try {
    const run = await mutate({ root, files: ['src/tiny.ts'], workers: 3, timeout: 3000 })

    expect(run.testFiles).toBe(2)
    expect(run.failing).toEqual(['tests/broken.test.ts'])
    expect(run.results.map(outcome)).toEqual([
      '4 boundary >= → >: survived',
      '9 skip-guard value < 0 → false: killed',
      '9 boundary < → <=: survived',
      '15 skip-guard !roles.some((each) => each === role) → false: killed',
      '15 drop-not !roles.some((each) => each === role) → roles.some((each) => each === role): killed',
      '15 some-every some → every: killed',
      '15 negate-eq === → !==: killed',
      '16 bool true → false: killed',
      '22 bool true → false: killed',
      // The loop never ends.
      '25 skip-guard rest === 0 → false: timed out',
      '25 negate-eq === → !==: killed',
      '31 skip-guard count > 1 → false: survived',
      '31 boundary > → >=: killed',
      '32 negate-eq === → !==: unreached',
    ])
    // No test runs for line 32's, which none reaches, though the plural test
    // reaches the line above it, so it is left out of the score.
    expect(run.results.map((result) => result.tests)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0])
    expect(score(run.results)).toBe((100 * 10) / 13)

    const report = formatReport(run)
    expect(report).toContain('score 76%: 9 killed, 1 timed out, 3 survived\nnot scored: 1 mutant on lines no test reaches, listed at the end')
    expect(report).toContain('partial: 1 test file left out, so a mutant only it would catch shows as a survivor')
    expect(report).toContain('  src/tiny.ts:4  boundary  >= → >\n      return age >= 18')
    expect(report).not.toContain('src/tiny.ts:32  negate-eq')
    expect(report.endsWith('not reached, not scored: no test runs these lines, so none ran; a test that loads them brings them into the score\n  src/tiny.ts  32')).toBe(true)
    expect(report).toContain('left out, failing with no mutant planted: tests/broken.test.ts')
    expect(report).not.toContain('crashed')

    // The working tree is never edited.
    expect(readFileSync(join(root, 'src', 'tiny.ts'), 'utf8')).toBe(readFileSync(fixture, 'utf8'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('a test file that fails under load runs again alone before it is left out', async () => {
  const marker = join(mkdtempSync(join(realpathSync(tmpdir()), 'mutate-load-')), 'ran')
  const root = tinyRepo({
    // Its first run fails, as one that loses to the others for memory does.
    'tests/load.test.ts': `import { expect, test } from 'bun:test'
import { existsSync, writeFileSync } from 'node:fs'
import { plural } from '../src/tiny'

test('passes once it has the machine', () => {
  const first = !existsSync(${JSON.stringify(marker)})
  writeFileSync(${JSON.stringify(marker)}, '')
  expect(first).toBe(false)
  expect(plural(2)).toBe('a pair')
})
`,
  })

  try {
    const run = await mutate({ root, files: ['src/tiny.ts'], workers: 2, timeout: 3000 })

    expect(run.failing).toEqual([])
    expect(run.testFiles).toBe(2)
    // Line 31's survivor in the fixture's own tests is caught by this file.
    expect(run.results.find((result) => result.line === 31 && result.operator === 'skip-guard')?.status).toBe('killed')
    expect(formatReport(run)).not.toContain('partial')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(dirname(marker), { recursive: true, force: true })
  }
}, 60_000)

test('each run has a temporary directory of its own, gone with the run, so a mutant cannot reach the real one', async () => {
  const seen = join(mkdtempSync(join(realpathSync(tmpdir()), 'mutate-temporary-')), 'seen')
  const root = tinyRepo({
    'tests/temporary.test.ts': `import { expect, test } from 'bun:test'
import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { plural } from '../src/tiny'

test('notes where its temporary directory is', () => {
  appendFileSync(${JSON.stringify(seen)}, [tmpdir(), process.env.TMP, process.env.TEMP].join('|') + '\\n')
  expect(plural(1)).toBe('one')
})
`,
  })

  try {
    await mutate({ root, files: ['src/tiny.ts'], workers: 2, timeout: 3000 })

    const directories = readFileSync(seen, 'utf8').trim().split('\n').flatMap((line) => line.split('|'))

    expect(new Set(directories.map((directory) => /popweb-mutate-[^/]+\/w\d+\.tmp$/.test(directory)))).toEqual(new Set([true]))
    // Each copy's its own, so a mutant in one cannot reach another's run.
    expect(new Set(directories).size).toBe(2)
    expect(existsSync(directories[0])).toBe(false)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(dirname(seen), { recursive: true, force: true })
  }
}, 60_000)

test('a test file under src/ gets no mutants: a change to a test is not a bug the tests should catch', async () => {
  const root = tinyRepo()
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root })

  try {
    git('add', '.')
    git('commit', '--quiet', '-m', 'Add the fixture')
    writeFileSync(join(root, 'src', 'tiny.test.ts'), `import { expect, test } from 'bun:test'\nimport { plural } from './tiny'\ntest('plural', () => expect(plural(1) === 'one').toBe(true))\n`)
    writeFileSync(join(root, 'src', 'tiny.ts'), `${readFileSync(fixture, 'utf8')}\nexport const isZero = (value: number) => value === 0\n`)

    const run = await mutate({ root, workers: 2, timeout: 3000 })

    expect([...new Set(run.results.map((result) => result.file))]).toEqual(['src/tiny.ts'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('the default number of workers leaves each its share of the memory', () => {
  const gibibytes = 1024 * 1024 * 1024

  expect(defaultWorkers(12, 24 * gibibytes)).toBe(6)
  expect(defaultWorkers(4, 64 * gibibytes)).toBe(3)
  expect(defaultWorkers(12, 2 * gibibytes)).toBe(1)
  expect(defaultWorkers(1, 64 * gibibytes)).toBe(1)
})

test('findMutants makes each function that returns an Effect recover from each tagged error it declares', async () => {
  const mutants = await findMutants(join(import.meta.dir, '..'), ['tests/fixtures/mutate/effect.ts'])
  const recovered = mutants.filter((mutant) => mutant.operator === 'swallow-tag')

  // takeTwice's callback has none of its own: its failures flow out through
  // takeTwice's. count declares no error, and first's NoSuchElementError is
  // Effect's, a dependency's.
  expect(recovered.map((mutant) => `${mutant.line} ${mutant.description}`)).toEqual([
    '9 Missing recovered as success',
    '9 SoldOut recovered as success',
    '16 Missing recovered as success',
    '16 SoldOut recovered as success',
    '21 Missing recovered as success',
  ])
  expect(recovered[2].replacement).toBe(
    '(take(item).pipe(Effect.flatMap(() => take(item)))).pipe(Effect.catchTag("Missing", () => Effect.succeed(undefined)))'
  )
  expect(recovered[0].replacement).toStartWith('{ return (() => {\n  const count = stock.get(item)')
})

test('mutate reports an error a function recovers from where no test makes it fail that way', async () => {
  const root = tinyRepo({ 'src/shop.ts': readFileSync(effectFixture, 'utf8'), 'tests/shop.test.ts': SHOP_TESTS, '.gitignore': 'node_modules\n' }, false)
  symlinkSync(join(import.meta.dir, '..', 'node_modules'), join(root, 'node_modules'))

  try {
    const run = await mutate({ root, files: ['src/shop.ts'], workers: 2 })
    const recovered = run.results.filter((result) => result.operator === 'swallow-tag')

    expect(recovered.map((result) => `${result.line} ${result.description}: ${result.status}`)).toEqual([
      '9 Missing recovered as success: killed',
      '9 SoldOut recovered as success: survived',
      '16 Missing recovered as success: survived',
      '16 SoldOut recovered as success: survived',
      // No test loads first's line.
      '21 Missing recovered as success: survived',
    ])
    expect(formatReport(run)).toContain('  src/shop.ts:9  swallow-tag  SoldOut recovered as success\n      export function take(')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('mutate puts each file back before planting the next mutant', async () => {
  // Both mutants run against the one test, a's first: left in place, a's
  // would fail it while b's runs.
  const root = tinyRepo(TWO_FILES, false)

  try {
    const run = await mutate({ root, files: ['src/a.ts', 'src/b.ts'], workers: 1 })

    expect(run.results.map(outcome)).toEqual(['1 bool true → false: killed', '1 boundary > → >=: survived'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('mutate, given no files, mutates only the src/ lines changed since the base', async () => {
  const root = tinyRepo()
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root })

  try {
    git('add', '.')
    git('commit', '--quiet', '-m', 'Add the fixture')
    const path = join(root, 'src', 'tiny.ts')
    writeFileSync(path, readFileSync(path, 'utf8').replace('return age >= 18', 'return age >= 21'))

    const run = await mutate({ root, workers: 1 })

    expect(run.results.map(outcome)).toEqual(['4 boundary >= → >: survived'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('mutate, given files and a base, mutates only the changed lines of those files', async () => {
  const root = tinyRepo(TWO_FILES, false)
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root })

  try {
    git('add', '.')
    git('commit', '--quiet', '-m', 'Add the files')
    writeFileSync(join(root, 'src', 'a.ts'), 'export const ready = true\nexport const off = false\n')
    writeFileSync(join(root, 'src', 'b.ts'), 'export const positive = (n: number) => n > 0\nexport const negative = (n: number) => n < 0\n')

    const run = await mutate({ root, files: ['src/a.ts'], base: 'HEAD', workers: 1 })

    expect(run.results.map((result) => `${result.file}:${result.line} ${result.original}`)).toEqual(['src/a.ts:2 false'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('a test file package.json declares reaches a file runs against its mutants, where coverage cannot see it', async () => {
  const root = tinyRepo(SUBPROCESS, false)

  try {
    const run = await mutate({ root, files: ['src/check.ts'], workers: 2 })

    expect(run.testFiles).toBe(1)
    expect(run.results.map(outcome)).toEqual([
      '2 boundary > → >=: killed',
      '6 boundary < → <=: survived',
      '11 logic && → ||: killed',
    ])
    expect(run.results.map((result) => result.tests)).toEqual([1, 1, 1])
    expect(formatReport(run)).not.toContain('not scored')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('a declaration in package.json that names no test file, or is not a map of globs to test files, is refused', async () => {
  const declaring = (reachedBy: { readonly [glob: string]: string | readonly string[] }) =>
    tinyRepo({ 'package.json': JSON.stringify({ 'popweb-mutate': { reachedBy } }) })
  const gone = declaring({ 'src/**': ['tests/gone.test.ts'] })
  const source = declaring({ 'src/**': ['src/tiny.ts'] })
  // One test file, not a list of them.
  const bare = declaring({ 'src/**': 'tests/tiny.test.ts' })

  try {
    await expect(mutate({ root: gone, files: ['src/tiny.ts'], workers: 1 })).rejects.toThrow(
      `package.json's "popweb-mutate" reachedBy names tests/gone.test.ts, which is no test file in the repository.`
    )
    await expect(mutate({ root: source, files: ['src/tiny.ts'], workers: 1 })).rejects.toThrow('reachedBy names src/tiny.ts, which is no test file')
    await expect(mutate({ root: bare, files: ['src/tiny.ts'], workers: 1 })).rejects.toThrow(
      `package.json's "popweb-mutate" takes { "reachedBy"?: { "<glob of src/ files>": ["<test file>"] }, "shared"?: ["<dir>"] }`
    )
  } finally {
    for (const root of [gone, source, bare]) rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('a file tracked under dist/ is copied into each copy, which then has no link to dist/', async () => {
  const root = tinyRepo({
    'src/b.ts': TWO_FILES['src/b.ts'],
    'dist/version.txt': '1\n',
    'test/b.test.ts': `import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { positive } from '../src/b'

test('positive', () => {
  expect(readFileSync('dist/version.txt', 'utf8')).toBe('1\\n')
  expect(positive(5)).toBe(true)
})
`,
  }, false)

  try {
    const run = await mutate({ root, files: ['src/b.ts'], workers: 1 })

    expect(run.results.map(outcome)).toEqual(['1 boundary > → >=: survived'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('popweb-mutate prints the report, and fails only when the score is under --fail-under', () => {
  const root = tinyRepo(TWO_FILES, false)
  const cli = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' })

  try {
    const passing = cli('src/a.ts', 'src/b.ts', '--fail-under', '50')
    expect(passing.status).toBe(0)
    expect(passing.stdout).toContain('score 50%: 1 killed, 0 timed out, 1 survived')
    expect(passing.stdout).toContain('  src/b.ts:1  boundary  > → >=\n')

    expect(cli('src/a.ts', 'src/b.ts', '--fail-under', '51').status).toBe(1)

    const wrong = cli('test/b.test.ts')
    expect(wrong.status).toBe(2)
    expect(wrong.stderr).toContain('test/b.test.ts is not a TypeScript file in src/.')

    const help = cli('--help')
    expect(help.status).toBe(0)
    expect(help.stdout).toStartWith('Usage: popweb-mutate [files...]')

    const unknown = cli('--nope')
    expect(unknown.status).toBe(2)
    expect(unknown.stderr).toContain("Unknown option '--nope'")
    expect(unknown.stderr).toContain('Usage: popweb-mutate')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

test('changedLines reads the lines each file gained from a diff without context', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -3 +3,2 @@',
    '-old',
    '+new',
    '+++ an added line that looks like a header',
    '@@ -10,2 +11,0 @@',
    '-removed',
    '-removed',
    '@@ -20 +19 @@',
    '-before',
    '+after',
    'diff --git a/src/b.ts b/src/b.ts',
    'deleted file mode 100644',
    '--- a/src/b.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-removed',
  ].join('\n')

  expect(changedLines(diff)).toEqual(new Map([['src/a.ts', new Set([3, 4, 19])]]))
})

/** A result with nothing but its file, lines and status set apart from a placeholder mutant. */
const resultAt = (file: string, line: number, status: Result['status'], lastLine = line): Result => ({
  file,
  line,
  lastLine,
  start: 0,
  end: 1,
  original: '>',
  replacement: '>=',
  operator: 'boundary',
  source: 'a > b',
  status,
  tests: status === 'unreached' ? 0 : 1,
})

test('the lines no test reaches are listed by file as ranges, apart from a score that leaves them out', () => {
  const run = {
    testFiles: 1,
    failing: [],
    results: [
      resultAt('src/a.ts', 2, 'killed'),
      resultAt('src/page.tsx', 3, 'unreached'),
      resultAt('src/page.tsx', 4, 'unreached', 5),
      resultAt('src/page.tsx', 9, 'unreached'),
      resultAt('src/page.tsx', 9, 'unreached'),
      resultAt('src/b.ts', 7, 'unreached'),
    ],
  }

  expect(score(run.results)).toBe(100)

  const report = formatReport(run)
  expect(report).toContain('score 100%: 1 killed, 0 timed out, 0 survived\nnot scored: 5 mutants on lines no test reaches, listed at the end')
  // Only what some test reaches is scored, by file and by operator.
  expect(report).toContain('by file\n  src/a.ts  100%  1/1\n\nby operator\n  boundary  100%  1/1\n')
  expect(report.endsWith('so none ran; a test that loads them brings them into the score\n  src/b.ts      7\n  src/page.tsx  3-5, 9')).toBe(true)
})

test('a run whose lines no test reaches has no score to give', () => {
  const report = formatReport({ testFiles: 0, failing: [], results: [resultAt('src/page.tsx', 3, 'unreached')] })

  expect(report).toContain('score: none, as no test reaches any of their lines')
  expect(report).not.toContain('by file')
})

test('runs on one machine take turns in its slots, so two given one test run at a time never run tests together', async () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'mutate-slots-')))
  const log = join(scratch, 'log')
  const slow = `import { expect, test } from 'bun:test'
import { appendFileSync } from 'node:fs'
import { plural } from '../src/tiny'

test('notes when it runs', async () => {
  appendFileSync(${JSON.stringify(log)}, 'start\\n')
  await Bun.sleep(150)
  appendFileSync(${JSON.stringify(log)}, 'end\\n')
  expect(plural(1)).toBe('one')
})
`
  const repos = [0, 1].map(() => tinyRepo({ 'src/tiny.ts': readFileSync(fixture, 'utf8'), 'tests/slow.test.ts': slow }, false))

  try {
    const runs = await Promise.all(repos.map((root) => mutate({ root, files: ['src/tiny.ts'], workers: 1, timeout: 5000, slots: join(scratch, 'slots') })))

    expect(runs.map((run) => run.results.some((result) => result.status === 'killed'))).toEqual([true, true])

    let running = 0
    let most = 0
    const events = readFileSync(log, 'utf8').trim().split('\n')
    for (const event of events) {
      running += event === 'start' ? 1 : -1
      most = Math.max(most, running)
    }
    expect(events.length).toBeGreaterThan(4)
    expect(most).toBe(1)
    // Every slot was given back.
    expect(spawnSync('ls', [join(scratch, 'slots')]).stdout.toString()).toBe('')
  } finally {
    for (const root of repos) rmSync(root, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
  }
}, 120_000)

test('a slot a run that died left is taken back, and one a live run holds is waited for', async () => {
  const slots = realpathSync(mkdtempSync(join(tmpdir(), 'mutate-slot-')))
  const ended = spawnSync(process.execPath, ['-e', '0'])

  try {
    writeFileSync(join(slots, '0'), `${ended.pid} ${hostname()} 0`)
    const holder = await Effect.runPromise(machineSlots(slots, 1, () => undefined).holding(Effect.sync(() => readFileSync(join(slots, '0'), 'utf8'))))

    expect(holder.startsWith(`${process.pid} ${hostname()} `)).toBe(true)
    expect(existsSync(join(slots, '0'))).toBe(false)

    // A live process holds it: this one, as another run in it would.
    writeFileSync(join(slots, '0'), `${process.pid} ${hostname()} held`)
    const waiting = performance.now()
    setTimeout(() => rmSync(join(slots, '0')), 400)
    await Effect.runPromise(machineSlots(slots, 1, () => undefined).holding(Effect.void))

    expect(performance.now() - waiting).toBeGreaterThanOrEqual(350)
  } finally {
    rmSync(slots, { recursive: true, force: true })
  }
})

test('matrix mode builds a Mutant x Test kill matrix, exposing zero-kill and redundant tests', async () => {
  const root = tinyRepo(
    {
      'src/tiny.ts': readFileSync(fixture, 'utf8'),
      'tests/strong.test.ts': `import { expect, test } from 'bun:test'
import { allowed, isAdult, plural } from '../src/tiny'

test('isAdult boundary', () => {
  expect(isAdult(18)).toBe(true)
  expect(isAdult(17)).toBe(false)
})

test('allowed role check', () => {
  expect(allowed('admin', ['admin', 'editor'])).toBe(true)
  expect(() => allowed('guest', ['admin'])).toThrow()
})

test('plural exact', () => {
  expect(plural(1)).toBe('one')
  expect(plural(2)).toBe('a pair')
})
`,
      // Only duplicates one assertion already covered by strong.test.ts -> 0 unique kills (redundant).
      'tests/duplicate.test.ts': `import { expect, test } from 'bun:test'
import { plural } from '../src/tiny'

test('plural one copy', () => {
  expect(plural(1)).toBe('one')
})
`,
      // Reaches isAdult without pinning behavior -> 0 kills (zero-kill theater test).
      'tests/theater.test.ts': `import { expect, test } from 'bun:test'
import { isAdult } from '../src/tiny'

test('isAdult returns boolean', () => {
  expect(typeof isAdult(30)).toBe('boolean')
})
`,
    },
    false,
  )
  const jsonOut = join(root, 'out', 'matrix.json')

  try {
    const run = await mutate({ root, files: ['src/tiny.ts'], workers: 2, timeout: 4000, matrix: true })

    expect(run.testQuality).toBeDefined()
    const byFile = new Map((run.testQuality ?? []).map((entry) => [entry.file, entry]))

    const strong = byFile.get('tests/strong.test.ts')
    const duplicate = byFile.get('tests/duplicate.test.ts')
    const theater = byFile.get('tests/theater.test.ts')

    expect(strong).toBeDefined()
    expect(strong!.mutantsKilled).toBeGreaterThan(0)
    expect(strong!.uniqueKills).toBeGreaterThan(0)
    expect(strong!.subsumedBy).toEqual([])

    expect(duplicate).toBeDefined()
    expect(duplicate!.mutantsKilled).toBeGreaterThan(0)
    expect(duplicate!.uniqueKills).toBe(0)
    expect(duplicate!.subsumedBy).toEqual(['tests/strong.test.ts'])

    expect(theater).toBeDefined()
    expect(theater!.mutantsReached).toBeGreaterThan(0)
    expect(theater!.mutantsKilled).toBe(0)
    expect(theater!.uniqueKills).toBe(0)

    // Case-level attribution catches the zero-kill theater case
    const theaterCase = (run.caseQuality ?? []).find((tc) => tc.file === 'tests/theater.test.ts')
    expect(theaterCase?.mutantsKilled).toBe(0)

    const report = formatReport(run)
    expect(report).toContain('test kill matrix')
    expect(report).toContain('tests/theater.test.ts')
    expect(report).toContain('[ZERO-KILL]')
    expect(report).toContain('[REDUNDANT: covered by tests/strong.test.ts]')
    expect(report).toContain('zero-kill test cases')
    expect(report).toContain('isAdult returns boolean')

    // CLI --matrix --json emits structured JSON output
    const cli = spawnSync(process.execPath, [script, 'src/tiny.ts', '--matrix', '--workers', '2', '--timeout', '4', '--json', jsonOut], {
      cwd: root,
      encoding: 'utf8',
    })
    expect(cli.status).toBe(0)
    const parsed = JSON.parse(readFileSync(jsonOut, 'utf8')) as { readonly score: number; readonly testQuality: readonly unknown[] }
    expect(typeof parsed.score).toBe('number')
    expect(parsed.testQuality.length).toBe(3)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 90_000)
