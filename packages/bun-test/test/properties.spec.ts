import { Arbitrary, Effect, Layer, Schema } from "effect"
import { it, withLayer } from "../src/index"
import { afterAll, describe, expect } from "bun:test"

it.prop(
  "preserves input order and inferred types for mixed generators",
  [Schema.Int, Arbitrary.Constant("name")],
  ([n, key]) => {
    expect(Number.isInteger(n)).toBe(true)
    expect(key.toUpperCase()).toBe("NAME")
  },
)

describe("property scopes", () => {
  let acquired = 0
  let released = 0
  let active = 0
  let runs = 0

  const shared = withLayer(
    Layer.effectDiscard(
      Effect.acquireRelease(
        Effect.sync(() => ++acquired),
        () => Effect.sync(() => ++released),
      ),
    ),
  )

  shared.effect.prop(
    "shares the layer across cases and releases each case before the next one",
    [Schema.String],
    () =>
      Effect.gen(function* () {
        expect(acquired).toBe(1)
        expect(released).toBe(0)
        expect(active).toBe(0)
        yield* Effect.acquireRelease(
          Effect.sync(() => ++active),
          () => Effect.sync(() => --active),
        )
        runs++
      }),
    { arbitrary: { runs: 3 } },
  )

  afterAll(() => {
    expect(runs).toBe(3)
    expect(active).toBe(0)
    expect(released).toBe(1)
  })
})

it("shrinks a thrown assertion and replays its minimized input", () => {
  const run = (replay = "") => {
    const child = Bun.spawnSync(
      [process.execPath, "test", require.resolve("./failure.fixture.ts")],
      {
        env: { ...process.env, PROPERTY_REPLAY: replay },
      },
    )
    const report = Bun.stripANSI(child.stderr.toString())
    expect(child.exitCode).toBe(1)
    expect(report).toContain("deliberate failure")
    expect(report).toContain("Shrunk input: [0]")
    const token = /^Replay: (.+)$/m.exec(report)?.[1]
    if (!token) throw new Error(report)
    return token
  }

  const token = run()
  expect(run(token)).toBe(token)
})
