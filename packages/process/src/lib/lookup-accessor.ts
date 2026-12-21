import { Effect, type Schema } from "effect"
import type { LookupFieldMetadata, LookupItem } from "@pf/form-schema"

/**
 * Input for independent lookup queries — just filter.
 */
export type QueryInput = { readonly filter: string }

/**
 * Extracts the field name literal from a LookupAccessor.
 */
type ExtractFieldName<T> =
  // biome-ignore lint/suspicious/noExplicitAny: type-level extraction
  T extends LookupAccessor<any, infer K> ? K : never

/**
 * Input for dependent lookup queries — filter + required dep values.
 */
// biome-ignore lint/suspicious/noExplicitAny: type-level extraction
export type DependentQueryInput<D extends LookupAccessor<any, any>[]> = {
  readonly filter: string
} & { readonly [F in ExtractFieldName<D[number]>]: string }

/**
 * Internal override stored by LookupAccessor/LookupBuilder.
 */
export interface LookupOverride {
  readonly resolveSelection?: (
    value: string,
    parents: Readonly<Record<string, string>>,
  ) => Effect.Effect<LookupItem | null, unknown, unknown>
  readonly query: (
    input: Record<string, string>,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<LookupItem>, unknown, unknown>
  readonly dependencies?: ReadonlyArray<string>
}

/**
 * Storage interface so accessors can write back without depending on Form.
 */
export interface LookupOverrideStore {
  _setLookupResolver(
    fieldName: string,
    resolve: NonNullable<LookupFieldMetadata["resolve"]>,
  ): void
  _setLookupOverride(fieldName: string, override: LookupOverride): void
}

/**
 * Typed accessor for a single lookup field on a Form.
 *
 * Call `.setQuery()` for independent lookups, or
 * `.dependsOn([...]).setQuery()` for dependent lookups.
 */
export class LookupAccessor<
  TInput extends Schema.Struct.Fields,
  K extends string,
> {
  readonly fieldName: K
  private _store: LookupOverrideStore

  constructor(store: LookupOverrideStore, fieldName: K) {
    this._store = store
    this.fieldName = fieldName
  }

  /**
   * Set the query for an independent lookup (no dependencies).
   */
  setQuery(
    query: (
      input: QueryInput,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<LookupItem>, unknown, unknown>,
  ): void {
    this._store._setLookupOverride(this.fieldName, {
      query: query as LookupOverride["query"],
    })
  }

  /** Server-owned eligibility and label lookup, independent of search mode. */
  setResolver(resolve: NonNullable<LookupFieldMetadata["resolve"]>): void {
    this._store._setLookupResolver(this.fieldName, resolve)
  }

  /**
   * Declare dependencies on other lookup fields, returning a builder
   * whose `setQuery` receives the dependency values as typed input.
   */
  dependsOn<
    const D extends LookupAccessor<TInput, Exclude<keyof TInput & string, K>>[],
  >(deps: [...D]): LookupBuilder<TInput, K, D> {
    return new LookupBuilder(this._store, this.fieldName, deps)
  }
}

/**
 * Builder returned by `LookupAccessor.dependsOn()`.
 * Its `setQuery` callback receives `{ filter, ...depValues }`.
 */
export class LookupBuilder<
  _TInput extends Schema.Struct.Fields,
  K extends string,
  // biome-ignore lint/suspicious/noExplicitAny: type-level extraction
  D extends LookupAccessor<any, any>[],
> {
  private _store: LookupOverrideStore
  private _fieldName: K
  private _deps: D

  constructor(store: LookupOverrideStore, fieldName: K, deps: D) {
    this._store = store
    this._fieldName = fieldName
    this._deps = deps
  }

  /**
   * The optional resolver must check the selected ID against the same eligible
   * parent values as the query. Return null when the choice is unavailable.
   */
  setQuery(
    query: (
      input: DependentQueryInput<D>,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<LookupItem>, unknown, unknown>,
    resolve?: (
      value: string,
      parents: Readonly<Record<ExtractFieldName<D[number]>, string>>,
    ) => Effect.Effect<LookupItem | null, unknown, unknown>,
  ): void {
    const dependencies = this._deps.map((d) => d.fieldName)
    const complete = (
      parents: Readonly<Record<string, string>>,
    ): parents is Readonly<Record<ExtractFieldName<D[number]>, string>> =>
      dependencies.every(
        (key) => typeof parents[key] === "string" && parents[key] !== "",
      )
    this._store._setLookupOverride(this._fieldName, {
      query: query as LookupOverride["query"],
      dependencies,
      ...(resolve && {
        resolveSelection: (value, parents) =>
          complete(parents) ? resolve(value, parents) : Effect.succeed(null),
      }),
    })
  }
}
