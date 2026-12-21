import { Effect, Schema } from "effect"
import { it } from "../src/index"
import { expect } from "bun:test"

// Run only in a child Bun test process: this assertion must fail.
const replay = process.env["PROPERTY_REPLAY"]
it.effect.prop(
  "deliberate assertion failure",
  [Schema.Int],
  ([n]) =>
    Effect.sync(() => {
      expect(n, "deliberate failure").toBeNaN()
    }),
  replay ? { arbitrary: { replay, seed: 99 } } : undefined,
)
