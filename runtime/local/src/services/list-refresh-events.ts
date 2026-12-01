import { Config, Context, Effect, Layer, Schema } from "effect"
import { HttpClient } from "effect/http"
import { CommittedTables, recordWrittenTables } from "@pf/db-info"
import { ListRefreshEvents } from "@pf/graphql-api"
import {
  type Organisation,
  RawSqlWriteTracking,
  normalizePath,
} from "@pf/process"
import { createEventHub } from "./event-hub"
import { GraphqlServerUrl } from "./graphql-server-config"
import { postInternalEvent } from "./post-internal-event"

export const listRefreshCallbackPath = "/internal/list-refresh"
export const ListRefreshCallback = Schema.Struct({
  paths: Schema.Array(Schema.String),
})

export const ListRefreshEventsLive = Layer.effect(
  ListRefreshEvents,
  Effect.map(createEventHub<string>(), (hub) => ({
    emit: hub.emit,
    subscribe: (path) => hub.subscribe((changed) => changed === path),
  })),
)

const trackWatchedListWrites = (
  organisation: Organisation,
  publishPaths: (paths: readonly string[]) => Effect.Effect<void, unknown>,
): Context.Context<CommittedTables | RawSqlWriteTracking> => {
  const watched = organisation
    .lists()
    .filter((list) => list.watchTableNames?.length)
  const publish: CommittedTables["Service"] = (tables) => {
    const paths = watched
      .filter((list) => list.watchTableNames.some((table) => tables.has(table)))
      .map((list) => normalizePath(list.node.path))
    return paths.length === 0 ? Effect.void : publishPaths(paths)
  }

  return Context.make(CommittedTables, publish).pipe(
    Context.add(RawSqlWriteTracking, (client, tables) =>
      recordWrittenTables(client, publish, tables),
    ),
  )
}

export const localCommittedTables = (organisation: Organisation) =>
  Layer.effectContext(
    Effect.map(ListRefreshEvents, (events) =>
      trackWatchedListWrites(organisation, (paths) =>
        Effect.forEach(paths, events.emit, { discard: true }),
      ),
    ),
  )

export const workerCommittedTables = (organisation: Organisation) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      const baseUrl = yield* GraphqlServerUrl
      const secret = yield* Config.option(Config.String("INTERNAL_API_SECRET"))
      return trackWatchedListWrites(organisation, (paths) =>
        postInternalEvent(
          client,
          baseUrl,
          listRefreshCallbackPath,
          { paths },
          secret,
          (cause) => cause,
        ).pipe(Effect.timeout("2 seconds")),
      )
    }),
  )
