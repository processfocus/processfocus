// Adapt in tests/. This file uses only the public SDK exports.
import assert from "node:assert/strict"
import { Context, DateTime, Effect, Result, Schema as S } from "effect"
import type { Process, StepMeta } from "processfocus"

// The SDK erases callback requirements to unknown. This runner is for
// service-free callbacks. Provide real services for SQL-backed callbacks.
export const run = Effect.runPromiseWith(Context.makeUnsafe<unknown>(new Map()))

export function actor(id: string): StepMeta {
  return {
    user: { userId: id, sub: id },
    providerUser: {
      id,
      name: id,
      firstName: id,
      lastName: "Day",
      email: `${id}@example.org`,
      picture: "",
    },
    completedAt: DateTime.nowUnsafe(),
  }
}

// Test the SDK's submissionEffectSchema, including server validation.
export async function accepts(
  schema: Parameters<typeof S.decodeUnknownEffect>[0],
  input: unknown,
) {
  const result = await run(Effect.result(S.decodeUnknownEffect(schema)(input)))
  return Result.isSuccess(result)
}

// For a single successor with state-based conditions. Parallel paths and
// context-dependent conditions need the corresponding runtime scenarios.
export function next(process: Process, from: string, state: unknown = {}) {
  const graph = process.getGraph()
  const edges = graph.outEdges(from)
  const matched = edges.filter((edge) => {
    const { condition, isElse } = graph.getEdgeAttributes(edge)
    return !isElse && (!condition || condition(state))
  })
  const chosen = matched.length
    ? matched
    : edges.filter((e) => graph.getEdgeAttributes(e).isElse)
  assert.equal(chosen.length, 1, `Expected one successor of ${from}`)
  return graph.target(chosen[0])
}
