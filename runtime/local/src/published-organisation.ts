import { join, resolve } from "node:path"
import { Effect, Layer } from "effect"
import { OrganisationProvider, OrganisationProviderFromPath } from "@pf/process"

export const loadPublishedOrganisation = (orgPath: string) =>
  Effect.gen(function* () {
    const source = resolve(orgPath)
    const directory = join(source, ".processfocus/local-graphql")
    // Import the pointer so Bun watch restarts on publication.
    const slot: unknown = (yield* Effect.tryPromise(
      () => import(join(directory, "active.json")),
    )).default
    if (slot !== "a" && slot !== "b") {
      return yield* Effect.fail(
        new Error("Invalid local organisation import slot"),
      )
    }
    const slotPath = join(directory, slot)
    const provider = Layer.effect(
      OrganisationProvider,
      Effect.gen(function* () {
        const loaded = yield* OrganisationProvider.pipe(
          Effect.provide(OrganisationProviderFromPath(slotPath)),
        )
        // Policies, documents and other project-relative resources are still
        // resolved from the project, not the published slot.
        return { ...loaded, orgPath: source }
      }),
    )
    return { directory, slotPath, provider }
  })
