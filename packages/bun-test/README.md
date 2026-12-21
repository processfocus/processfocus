# @pf/bun-test

Import `it` from `@pf/bun-test` and assertions or hooks from `bun:test`.
Pass a tuple of Effect schemas or explicit `Arbitrary` generators. Schema
inputs generate decoded values. Encode them before sending them over HTTP.

```ts
import { Effect, Schema } from "effect"
import { it } from "@pf/bun-test"
import { expect } from "bun:test"

it.prop("preserves query values", [Schema.NonEmptyString], ([value]) => {
  const state = value.toWellFormed()
  const params = new URLSearchParams({ state })
  expect(new URLSearchParams(params.toString()).get("state")).toBe(state)
})

it.effect.prop(
  "encrypts and decrypts JSON",
  [Schema.Json],
  ([value]) => Effect.gen(function* () {
    const service = yield* EncryptionService
    const encrypted = yield* service.encrypt(value)
    expect(yield* service.decrypt(encrypted)).toEqual(value)
  }).pipe(Effect.provide(makeTestLayer())),
)
```

`it.prop` accepts synchronous or async callbacks. `it.effect.prop` scopes
each evaluation, including shrink attempts. To share expensive services for
one property, use `const it = withLayer(makeTestLayer())` from `@pf/bun-test`
and omit `Effect.provide` in the callback. Keep mutable fixtures independent
between evaluations.

A failed assertion, typed failure or `false` result triggers shrinking.
The defaults are `{ seed: 42, runs: 50, size: 20 }`. Override them with a
fourth argument such as `{ arbitrary: { runs: 100 }, timeout: 10000 }`.
Use `{ arbitrary: { seed: 123 } }` to explore a different set of cases.
To reproduce the minimized failure, copy the reported replay token as a
string into `{ arbitrary: { replay: '...' } }`.
