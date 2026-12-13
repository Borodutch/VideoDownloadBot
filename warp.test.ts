import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { supervise } from './warp'

// A fake wireproxy that notes each start in a file: the starts before the `good`th become a `dead`-second sleep (that
// exits with 0), the others live 4 s (past the tests' deadlines, so a kill would end them with 137, not their own 3) and
// exit with 3. up() passes once `good` starts are in.
async function run(good: number, dead: number, deadline: number) {
  const dir = await mkdtemp(join(tmpdir(), 'warp-'))
  const starts = join(dir, 'starts')
  const count = async () => (await readFile(starts, 'utf8').catch(() => '')).length
  try {
    const t0 = Date.now()
    const fake = `printf x >> '${starts}'; [ $(($(wc -c < '${starts}'))) -lt ${good} ] && exec sleep ${dead}; sleep 4; exit 3`
    const code = await supervise(
      ['sh', '-c', fake],
      async () => (await count()) >= good,
      deadline,
    )
    return { code, starts: await count(), ms: Date.now() - t0 }
  } finally {
    await rm(dir, { recursive: true })
  }
}

test('supervise: a start that passes is kept until it exits', async () => {
  // It passes by the second probe, about 1 s in, and outlives the 2.5 s deadline: killed then, it would end with 137
  // (SIGKILL), not its own 3, and a second start would follow
  expect(await run(1, 30, 2500)).toMatchObject({ code: 3, starts: 1 })
}, 20_000)

test('supervise: a start that does not pass in time is killed and started again', async () => {
  // The first two starts never pass and are killed after the 2.5 s deadline (3 s in, after three 1 s retry waits), not
  // their 30 s; the third has two more probes after the first, should that one run before it noted its start
  const r = await run(3, 30, 2500)
  expect(r).toMatchObject({ code: 3, starts: 3 })
  expect(r.ms).toBeLessThan(20_000)
}, 60_000)

test('supervise: a process that exits before passing ends it', async () => {
  // It never passes, and its `exec sleep 0` exits (with 0) well before the deadline
  expect(await run(99, 0, 10_000)).toMatchObject({ code: 0, starts: 1 })
})

test('supervise: a process killed by a signal before passing ends it', async () => {
  // Bun leaves exitCode null for it (signalCode is set): missed, supervise would probe on until the deadline and start
  // it again, past this test's 5 s
  expect(await supervise(['sh', '-c', 'kill -9 $$'], async () => false, 10_000)).toBe(137)
})
