/* oxlint-disable effecttsgo/async-function -- Gate tests exercise subprocess orchestration and temporary directories directly. */
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { commandPolicy } from '../../src/fence/command-policy.js'
import {
  discoverTestFiles,
  gateCommand,
  parseBunfigTest,
  parseTestCounts,
  parseTestFileTimings,
  shardTestFiles,
} from '../../src/fence/gate.js'

describe('parseBunfigTest', () => {
  test('reads timeout, root, and pathIgnorePatterns only from [test]', () => {
    const config = parseBunfigTest(`
[install]
timeout = 99999
linker = "hoisted"

[test]
# Full D1 runs pass Bun's 5s default.
preload = ["./test/preload.ts"]
timeout = 20_000 # milliseconds
root = "test"
pathIgnorePatterns = ["evals/**", 'fixtures/*.test.ts']

[run]
timeout = 1234
`)
    expect(config).toEqual({
      timeout: 20_000,
      root: 'test',
      pathIgnorePatterns: ['evals/**', 'fixtures/*.test.ts'],
    })
  })
})

describe('shardTestFiles & timing parsers', () => {
  test('packs heavy files onto distinct shards using LPT and recorded timings', () => {
    const files = ['test/a.test.ts', 'test/b.test.ts', 'test/c.test.ts', 'src/u.test.ts']
    const shards = shardTestFiles(files, 2, {
      'test/a.test.ts': 30_000,
      'test/b.test.ts': 25_000,
      'test/c.test.ts': 5_000,
      'src/u.test.ts': 100,
    })

    expect(shards).toHaveLength(2)
    expect(shards[0]).toContain('test/a.test.ts')
    expect(shards[1]).toContain('test/b.test.ts')
    // Light files fill the lighter shard first.
    expect(shards[1]).toContain('test/c.test.ts')
  })

  test('sums per-file timings and counts from bun test output', () => {
    const output = [
      'bun test v1.4.4',
      '',
      'test/alpha.test.ts:',
      '(pass) one [12.50ms]',
      '(pass) two [7.50ms]',
      '',
      'src/beta.test.ts:',
      '(pass) fast [0.40ms]',
      '',
      ' 3 pass',
      ' 0 fail',
      ' 11 expect() calls',
    ].join('\n')

    expect(parseTestCounts(output)).toEqual({ pass: 3, fail: 0, expects: 11 })
    expect(parseTestFileTimings(output, new Set(['test/alpha.test.ts', 'src/beta.test.ts']))).toEqual({
      'test/alpha.test.ts': 20,
      'src/beta.test.ts': 0.4,
    })
  })
})

describe('gateCommand', () => {
  function makeFixture() {
    const root = mkdtempSync(join(tmpdir(), 'popweb-gate-test-'))
    const slots = join(root, '.slots')
    const timingsPath = join(root, '.timings.json')
    mkdirSync(join(root, 'test'), { recursive: true })
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'bunfig.toml'), '[test]\ntimeout = 15000\n')
    writeFileSync(
      join(root, 'test', 'alpha.test.ts'),
      `import { expect, test } from 'bun:test'\ntest('alpha', () => { expect(1 + 1).toBe(2) })\n`
    )
    writeFileSync(
      join(root, 'src', 'beta.test.ts'),
      `import { expect, test } from 'bun:test'\ntest('beta', () => { expect('ok').toBe('ok') })\n`
    )
    return {
      root,
      slots,
      timingsPath,
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    }
  }

  test('runs static checks and sharded tests in parallel, caches timings, and passes --timeout from bunfig.toml', async () => {
    const fixture = makeFixture()
    try {
      // Hidden subdirectories (such as lint fixture `.app` dirs) are skipped just as `bun test` skips them.
      mkdirSync(join(fixture.root, 'test', '.hidden'), { recursive: true })
      writeFileSync(join(fixture.root, 'test', '.hidden', 'ignored.test.ts'), 'throw new Error("should not run")\n')
      expect(discoverTestFiles(fixture.root)).toEqual(['src/beta.test.ts', 'test/alpha.test.ts'])

      const answer = await gateCommand(['--workers', '2'], {
        cwd: fixture.root,
        slots: fixture.slots,
        timingsPath: fixture.timingsPath,
        commands: {
          tsc: [process.execPath, '-e', 'process.exit(0)'],
          oxlint: [process.execPath, '-e', 'process.exit(0)'],
          debt: () => ({ stdout: 'Lint debt: 0 disable directives.\n', stderr: '', exitCode: 0 }),
        },
      })

      expect(answer.exitCode).toBe(0)
      expect(answer.stdout).toContain('Checks passed (tsc')
      expect(answer.stdout).toContain('Tests passed: 2 pass, 0 fail, 2 expect() calls across 2 files (2 shards')
      expect(existsSync(fixture.timingsPath)).toBe(true)

      const cached = JSON.parse(readFileSync(fixture.timingsPath, 'utf8')) as Record<string, number>
      expect(Object.keys(cached).sort()).toEqual(['src/beta.test.ts', 'test/alpha.test.ts'])
    } finally {
      fixture.cleanup()
    }
  })

  test('fast-fails and terminates sibling steps when a check fails', async () => {
    const fixture = makeFixture()
    try {
      const started = performance.now()
      const answer = await gateCommand(['--workers', '2'], {
        cwd: fixture.root,
        slots: fixture.slots,
        timingsPath: fixture.timingsPath,
        commands: {
          tsc: [process.execPath, '-e', 'setTimeout(() => process.exit(0), 20_000)'],
          oxlint: [process.execPath, '-e', 'console.error("lint boom"); process.exit(1)'],
          debt: () => ({ stdout: '', stderr: '', exitCode: 0 }),
        },
      })
      const elapsed = performance.now() - started

      expect(answer.exitCode).toBe(1)
      expect(answer.stderr).toContain('Commit gate failed in oxlint')
      expect(answer.stderr).toContain('lint boom')
      // Killed the 20s tsc child instead of waiting for it.
      expect(elapsed).toBeLessThan(5_000)
    } finally {
      fixture.cleanup()
    }
  })

  test('respects --tests-only and rejects unknown or invalid flags', async () => {
    const fixture = makeFixture()
    try {
      const testsOnly = await gateCommand(['--tests-only', '--workers=2'], {
        cwd: fixture.root,
        slots: fixture.slots,
        timingsPath: fixture.timingsPath,
      })
      expect(testsOnly.exitCode).toBe(0)
      expect(testsOnly.stdout).not.toContain('Checks passed')
      expect(testsOnly.stdout).toContain('2 pass, 0 fail')

      const badFlag = await gateCommand(['--no-lint'], { cwd: fixture.root })
      expect(badFlag.exitCode).toBe(1)
      expect(badFlag.stderr).toContain('Unknown option')

      const badWorkers = await gateCommand(['--workers', '0'], { cwd: fixture.root })
      expect(badWorkers.exitCode).toBe(1)
      expect(badWorkers.stderr).toContain('Invalid --workers')
    } finally {
      fixture.cleanup()
    }
  })

  test('is allowed by the fence command policy without asking', () => {
    expect(commandPolicy('bunx popweb-fence gate').decision).toBe('allow')
    expect(commandPolicy('popweb-fence gate --workers 4').decision).toBe('allow')
  })

  test('forwards bunfig.toml timeout to bun test and shares machine slots across concurrent runs', async () => {
    const fixture = makeFixture()
    try {
      const logPath = join(fixture.root, 'invocations.log')
      const fakeBun = join(fixture.root, 'fake-bun.sh')
      writeFileSync(
        fakeBun,
        `#!/bin/sh
echo "START $$ $@" >> "${logPath}"
sleep 0.15
echo "END $$" >> "${logPath}"
echo " 1 pass"
echo " 0 fail"
echo " 1 expect() calls"
`,
        { mode: 0o755 }
      )
      // Plant a stale slot from a dead PID to verify reclamation.
      mkdirSync(fixture.slots, { recursive: true })
      writeFileSync(join(fixture.slots, '0'), `999999999 ${hostname()} 0`)

      const opts = {
        cwd: fixture.root,
        slots: fixture.slots,
        timingsPath: fixture.timingsPath,
        bunBin: fakeBun,
      }
      const [first, second] = await Promise.all([
        gateCommand(['--tests-only', '--workers', '1'], opts),
        gateCommand(['--tests-only', '--workers', '1'], opts),
      ])

      expect(first.exitCode).toBe(0)
      expect(second.exitCode).toBe(0)

      const lines = readFileSync(logPath, 'utf8').trim().split('\n')
      // Both invocations received --timeout=15000 from bunfig.toml.
      const starts = lines.filter((line) => line.startsWith('START '))
      expect(starts).toHaveLength(2)
      for (const line of starts) expect(line).toContain('--timeout=15000')

      // With --workers 1 sharing one slot pool, the two runs never overlapped: START, END, START, END.
      expect(lines.map((line) => line.split(' ')[0])).toEqual(['START', 'END', 'START', 'END'])
    } finally {
      fixture.cleanup()
    }
  })
})
