import {
  Arbitrary,
  Cause,
  Effect,
  Layer,
  type Schema,
  type Scope,
} from "effect"
import { test } from "bun:test"

type Input = Schema.Constraint | Arbitrary.Arbitrary<unknown>
type Value<A> =
  A extends Arbitrary.Arbitrary<infer V>
    ? V
    : A extends Schema.Constraint
      ? A["Type"]
      : never
type Values<T extends readonly Input[]> = { [K in keyof T]: Value<T[K]> }
type Options = {
  readonly arbitrary?: Arbitrary.CheckOptions
  readonly timeout?: number
}
// biome-ignore lint/suspicious/noConfusingVoidType: Assertion callbacks return void; predicates return boolean.
type Result = boolean | void

// Array.map loses tuple positions; Arbitrary.all preserves their order.
function tuple<const T extends readonly Input[]>(
  inputs: T,
): Arbitrary.Arbitrary<Values<T>>
function tuple(
  inputs: readonly Input[],
): Arbitrary.Arbitrary<readonly unknown[]> {
  return Arbitrary.all(
    inputs.map((input) =>
      Arbitrary.isArbitrary(input) ? input : Arbitrary.schema(input),
    ),
  )
}

const makeTest = () => test.extend({})
const bun = makeTest()

type EffectProperty<R> = <const T extends readonly Input[], E>(
  name: string,
  inputs: T,
  property: (values: Values<T>) => Effect.Effect<Result, E, R | Scope.Scope>,
  options?: Options,
) => void

const effectProperty =
  <R, L>(layer: Layer.Layer<R, L>): EffectProperty<R> =>
  (name, inputs, property, options) => {
    bun(
      name,
      async ({ signal }) => {
        const check = Arbitrary.checkEffect(
          tuple(inputs),
          (values) =>
            Effect.suspend(() => property(values)).pipe(
              Effect.scoped,
              Effect.map((result) => result !== false),
              // Assertions throw defects. Make them shrinkable, but preserve cancellation.
              Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                  ? Effect.interrupt
                  : Effect.fail(cause),
              ),
            ),
          { seed: 42, runs: 50, size: 20, ...options?.arbitrary },
        )
        const result = await Effect.runPromise(
          check.pipe(Effect.provide(layer)),
          { signal },
        )
        const failure = Arbitrary.formatCheckFailure(result)
        if (failure !== undefined) throw new Error(failure)
      },
      options?.timeout,
    )
  }

const check = effectProperty(Layer.empty)
const prop = <const T extends readonly Input[]>(
  name: string,
  inputs: T,
  property: (values: Values<T>) => Result | Promise<Result>,
  options?: Options,
): void =>
  check(
    name,
    inputs,
    (values) => Effect.promise(async () => property(values)),
    options,
  )

type Test<R> = typeof bun & {
  readonly prop: typeof prop
  readonly effect: { readonly prop: EffectProperty<R> }
}

/** Share the layer within each property, while scoping each generated case separately. */
export const withLayer = <R, E>(layer: Layer.Layer<R, E>): Test<R> =>
  Object.assign(makeTest(), {
    prop,
    effect: { prop: effectProperty(layer) },
  })

export const it: Test<never> = withLayer(Layer.empty)
