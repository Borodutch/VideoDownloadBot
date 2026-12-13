// The WARP image's CMD (Tugport target `warp`, Dockerfile): runs wireproxy, starting it again while its tunnel is dead.
// About a third of wireproxy's starts never get Cloudflare's handshake reply and stay dead for the life of the process,
// while a new process in the same container is independent (#1546), so a start whose proxy hasn't fetched the trace
// 10 s in (a good one does within 2 s) is killed, about 12 s in, and the next one tried. Once the trace has passed, it
// only waits: a tunnel that dies later turns the container unhealthy, and Tugport restarts it
// (health.restart_unhealthy, #1146).
// The service's only watch path is the Dockerfile, so a change here deploys WARP only with a Dockerfile change.

// Whether WARP carries the trace, fetched from an IPv6 literal (so wireproxy can't pick IPv4): the bot sends YouTube to
// WARP over IPv6 alone (#1132). A dead tunnel never answers, so the fetch gives up after `timeout` ms.
export async function traced(timeout: number, log = false) {
  try {
    const r = await fetch('https://[2606:4700:4700::1111]/cdn-cgi/trace', {
      proxy: 'http://127.0.0.1:25345',
      signal: AbortSignal.timeout(timeout),
    })
    const t = await r.text()
    if (log) console.log(t)
    return /^warp=(on|plus)$/m.test(t)
  } catch (e) {
    if (log) console.log(String(e))
    return false
  }
}

// Runs cmd until up() passes, starting it again whenever it hasn't within `deadline` ms, then resolves with the exit
// code of the process that passed, or of one that exits on its own first
export async function supervise(cmd: string[], up: () => Promise<boolean>, deadline = 10_000) {
  for (;;) {
    const child = Bun.spawn(cmd, { stdio: ['ignore', 'inherit', 'inherit'] })
    const start = Date.now()
    let ok = false
    // A process killed by a signal (OOM) keeps exitCode null and has signalCode instead
    const alive = () => child.exitCode === null && child.signalCode === null
    while (!ok && alive() && Date.now() - start < deadline)
      if (!(ok = await up())) await Bun.sleep(1000)
    if (ok || !alive()) return child.exited
    console.error(`warp: no WARP trace ${deadline / 1000} s after wireproxy started, starting it again`)
    child.kill('SIGKILL') // a dead tunnel has nothing to save
    await child.exited
  }
}

if (import.meta.main) {
  // `bun warp.ts check` is the image's HEALTHCHECK
  if (process.argv[2] === 'check') process.exit((await traced(10_000, true)) ? 0 : 1)
  // Stopping exits at once: wireproxy has nothing to save, and goes with the container's PID 1 (this process, or
  // Tugport's init once this exits)
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0))
  process.exit(await supervise(['wireproxy', '-s', '-c', '/wireproxy.conf'], () => traced(5_000)))
}
