// Optional Linux preview for an inspected, fictional, standalone starter.
// Uses a fresh database and browser profile. See local-preview.md.
import { spawn } from "node:child_process"
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"

const [mode, email] = process.argv.slice(2)
if (
  !["--fictional", "--supervise", "--isolated"].includes(mode) ||
  !/^[a-z0-9._+-]+@example\.(com|org|net)$/i.test(email ?? "") ||
  process.platform !== "linux"
) {
  throw Error(
    "Use Linux and a fictional invitation: bun preview.ts --fictional admin@example.com",
  )
}

// A detached supervisor owns the disposable files and the runtime. It reports
// status only. Keep all CLI output (including the registration link) private.
if (mode === "--fictional") {
  const child = spawn(
    process.execPath,
    ["--no-env-file", import.meta.path, "--supervise", email],
    {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  )
  const lines = createInterface({ input: child.stdout })
  const line = await new Promise<string>((resolve) => {
    lines.once("line", resolve)
    lines.once("close", () => resolve("Preview failed to start."))
  })
  lines.close()
  child.stdout.destroy()
  child.unref()
  console.log(line)
  if (!line.startsWith("Ready: ")) process.exitCode = 1
} else if (mode === "--supervise") {
  // Only this supervisor removes anything. It always creates the directory
  // itself, and waits for the whole private PID namespace to exit first.
  process.umask(0o077)
  const root = mkdtempSync(join(resolve(tmpdir()), "pf-preview-"))
  const app = join(root, "app")
  const outsideApp = new Error(
    "Preview requires a standalone app with its own node_modules. Hoisted dependencies are unsupported.",
  )
  let started = false
  try {
    const bwrap = Bun.which("bwrap")
    if (!bwrap) throw Error()
    const dependencies = join(process.cwd(), "node_modules")
    // Only the app's dependency tree will be mounted inside the preview.
    const packageVersion = (name: string): string => {
      const file = realpathSync(
        Bun.resolveSync(`${name}/package.json`, process.cwd()),
      )
      if (!file.startsWith(`${dependencies}/`)) throw outsideApp
      const version: unknown = JSON.parse(readFileSync(file, "utf8")).version
      if (typeof version !== "string" || !version) throw Error()
      return version
    }
    const sdkVersion = packageVersion("processfocus")
    for (const pkg of ["@processfocus/cli", "@processfocus/runtime-local"]) {
      if (packageVersion(pkg) !== sdkVersion) throw Error()
    }
    if (
      !lstatSync(dependencies).isDirectory() ||
      ["node_modules", "src", "cedar", "drizzle"].some((folder) =>
        root.startsWith(`${join(process.cwd(), folder)}/`),
      )
    )
      throw Error()
    for (const path of ["app", "home", "run", "tmp"])
      mkdirSync(join(root, path))
    for (const path of [
      "package.json",
      "bun.lock",
      "src",
      "cedar",
      "drizzle.config.ts",
      "tsconfig.json",
      "drizzle",
    ]) {
      if (!existsSync(path)) continue
      cpSync(path, join(app, path), {
        recursive: true,
        filter(file) {
          const info = lstatSync(file)
          if (
            !(info.isDirectory() || info.isFile()) ||
            resolve(file) === root ||
            /(^|\/)(\.env(?:\..*)?|.*\.(?:db|sqlite3?)(?:-(?:t?shm|wal|journal))?|.*\.(?:pem|key))$/i.test(
              file,
            )
          )
            throw Error()
          return true
        },
      })
    }
    cpSync(import.meta.path, join(root, "preview.ts"))
    // The project uses the public packages already installed. The worker sees
    // selected system files, the CLI tools, the copied project and
    // read-only dependencies. It has a new HOME and no outside network.
    const bin = "/opt/pf-preview/bin"
    const binaries = new Map([
      ["bun", process.execPath],
      ["node", Bun.which("node")],
      ["agent-browser", Bun.which("agent-browser")],
      ["chromium", Bun.which("chromium")],
    ])
    const mounts = [
      "/usr",
      "/bin",
      "/lib",
      "/lib64",
      "/etc/ld.so.cache",
      "/etc/passwd",
      "/etc/group",
      "/etc/hosts",
      "/etc/nsswitch.conf",
      "/etc/localtime",
      "/etc/fonts",
      "/etc/os-release",
      "/var/cache/fontconfig",
    ].flatMap((path) => ["--ro-bind-try", path, path])
    for (const [name, path] of binaries) {
      if (!path) throw Error()
      mounts.push("--ro-bind", realpathSync(path), join(bin, name))
    }
    const child = spawn(
      bwrap,
      [
        "--unshare-net",
        "--unshare-pid",
        "--unshare-ipc",
        "--die-with-parent",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
        "--dir",
        "/var/tmp",
        ...mounts,
        "--bind",
        root,
        root,
        "--ro-bind",
        dependencies,
        join(app, "node_modules"),
        "--chdir",
        app,
        "--",
        join(bin, "bun"),
        "--no-env-file",
        "../preview.ts",
        "--isolated",
        email,
      ],
      {
        stdio: ["ignore", "inherit", "ignore"],
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          HOME: join(root, "home"),
          TMPDIR: join(root, "tmp"),
          XDG_RUNTIME_DIR: join(root, "run"),
        },
      },
    )
    started = true
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", () => resolve())
    })
  } catch (error) {
    if (error === outsideApp) console.log(outsideApp.message)
    else if (!started)
      console.log(
        "Preview failed: check packages, source files, Node.js, bwrap, chromium and agent-browser.",
      )
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
} else {
  const app = process.cwd()
  const root = resolve(app, "..")
  if (
    !/\/pf-preview-[A-Za-z0-9]+\/app$/.test(app) ||
    import.meta.path !== join(root, "preview.ts") ||
    tmpdir() !== join(root, "tmp") ||
    readFileSync("/proc/net/dev", "utf8")
      .trim()
      .split("\n")
      .slice(2)
      .some((line) => !/^\s*lo:/.test(line))
  )
    throw Error()
  const browser = join(root, "browser")
  const db = join(app, "db/pf.db")
  const session = `pf-${crypto.randomUUID().slice(0, 12)}`
  const stop = join(root, "stop")
  let stage = "checking the project"
  let closing = false
  let ready = false
  const requestStop = () => {
    closing = true
  }
  process.on("SIGINT", requestStop)
  process.on("SIGTERM", requestStop)
  try {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"))
    if (pkg.scripts?.dev !== "pf-runtime-local --dev --org .") throw Error()
    // Each socket receives a different unused port. Start the runtime with
    // explicit ports so it fails if another process has claimed one.
    const sockets = [1, 2, 3].map(() =>
      Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: { data() {} },
      }),
    )
    const [site, api, auth] = sockets.map((s) => String(s.port))
    for (const socket of sockets) socket.stop(true)
    const origin = `http://localhost:${site}`
    const env = {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      TMPDIR: join(root, "tmp"),
      PF_RUNTIME_ROOT: app,
      SQLITE_DATABASE_PATH: db,
      FRONTEND_BASE_URL: origin,
      OAUTH_ISSUER_URL: `http://localhost:${auth}`,
      NEXT_TELEMETRY_DISABLED: "1",
    }
    async function run(label: string, cmd: string[]) {
      stage = label
      if (closing) throw Error()
      const p = Bun.spawn(cmd, {
        cwd: app,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        timeout: 120_000,
      })
      const out = await new Response(p.stdout).text()
      if ((await p.exited) !== 0 || closing) throw Error()
      return out
    }
    const bun = (...args: string[]) => [process.execPath, ...args]
    const cli = (...args: string[]) => bun("run", "pfcli", ...args)
    await run("loading CLI guidance", cli("skills", "get", "core"))
    await run(
      "importing the copy",
      cli(
        "import",
        ".",
        "--database-path",
        db,
        "--issuer-url",
        env.OAUTH_ISSUER_URL,
      ),
    )
    stage = "starting the local runtime"
    const runtime = spawn(
      process.execPath,
      [
        "run",
        "dev",
        "--no-open",
        "--dashboard-port",
        site,
        "--graphql-port",
        api,
        "--auth-port",
        auth,
      ],
      { cwd: app, env, detached: true, stdio: "ignore" },
    )
    runtime.once("exit", requestStop)
    runtime.once("error", requestStop)
    const login = `${origin}/login`
    for (let attempt = 0; ; attempt++) {
      if (closing || attempt > 120) throw Error()
      const res = await fetch(login, {
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined)
      if (res) await res.body?.cancel()
      if (res?.ok) break
      await Bun.sleep(500)
    }

    // Give the named test browser its own HOME and socket directory. Never
    // connect to a desktop browser. The wrapper also requests clean shutdown.
    writeFileSync(
      browser,
      `#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ "\${1:-}" = stop ]; then touch stop; exit 0; fi
# Only the network-isolated worker can start the browser. Other clients
# may connect to the existing private daemon through its Unix socket.
exec env -i PATH="$PATH" HOME="$PWD/home" TMPDIR="$PWD/tmp" XDG_RUNTIME_DIR="$PWD/run" \\
  agent-browser --executable-path /opt/pf-preview/bin/chromium --session '${session}' "$@"
`,
      { mode: 0o700 },
    )
    const tab = (...args: string[]) =>
      run(`browser: ${args[0]}`, [browser, ...args])
    await tab("open", login)
    await tab("wait", "--text", "Sign in with Passkey", "--timeout", "30000")
    const endpoint = new URL((await tab("get", "cdp-url")).trim())
    stage = "connecting to the disposable tab"
    if (
      endpoint.protocol !== "ws:" ||
      !["localhost", "127.0.0.1"].includes(endpoint.hostname)
    )
      throw Error()
    const pages = await (
      await fetch(`http://${endpoint.host}/json/list`)
    ).json()
    const page = pages.find(
      (p: { type: string; url: string }) =>
        p.type === "page" && p.url === login,
    )
    const target = new URL(page.webSocketDebuggerUrl)
    if (target.protocol !== "ws:" || target.host !== endpoint.host)
      throw Error()
    const socket = new WebSocket(target)
    try {
      const deadline = AbortSignal.timeout(90_000)
      await new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve()
        socket.onerror = () => reject(Error())
        deadline.onabort = () => reject(Error())
      })
      let id = 0
      const send = (method: string, params: object = {}) =>
        new Promise<void>((resolve, reject) => {
          if (deadline.aborted) throw Error()
          deadline.onabort = () => reject(Error())
          socket.onmessage = ({ data }) => {
            const msg = JSON.parse(data)
            if (msg.id === id) msg.error ? reject(Error()) : resolve()
          }
          socket.send(JSON.stringify({ id: ++id, method, params }))
        })
      stage = "enabling a temporary passkey"
      await send("WebAuthn.enable")
      await send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          ctap2Version: "ctap2_1",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      })
      const link = await run(
        "creating the fictional invitation link",
        cli(
          "invitation",
          "registration-link",
          ".",
          "--email",
          email,
          "--database-path",
          db,
          "--frontend-url",
          origin,
        ),
      )
      const url = link.match(
        /http:\/\/localhost:\d+\/register\/passkey#token=[a-zA-Z0-9_.%=-]+/,
      )?.[0]
      if (!url || new URL(url).origin !== origin) throw Error()
      stage = "opening local registration"
      await send("Page.navigate", { url })
      await tab("wait", "--text", "Create passkey", "--timeout", "30000")
      await tab("find", "role", "button", "click", "--name", "Create passkey")
      await tab("wait", "--text", "My To-Dos", "--timeout", "45000")
    } finally {
      socket.close()
    }
    ready = true
    const path = `'${browser.replaceAll("'", "'\\''")}'`
    console.log(`Ready: ${path} snapshot -i ; close with ${path} stop`)
    const until = Date.now() + 20 * 60_000
    while (!closing && Date.now() < until && !existsSync(stop))
      await Bun.sleep(500)
  } catch {
    if (!ready)
      console.log(`Preview failed while ${stage}. See local-preview.md.`)
  } finally {
    if (existsSync(browser))
      Bun.spawnSync([browser, "close"], {
        cwd: root,
        stdout: "ignore",
        stderr: "ignore",
        timeout: 10_000,
      })
    // Exiting this PID namespace also stops any remaining runtime workers.
    process.exit(ready ? 0 : 1)
  }
}
