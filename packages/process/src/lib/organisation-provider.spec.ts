import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, FileSystem, Layer, Logger, Result } from "effect"
import { cleanupTempPath } from "../../../../scripts/test-temp.mjs"
import {
  OrganisationLoadError,
  OrganisationProvider,
  OrganisationProviderFromPath,
} from "./organisation-provider"
import { expect, it } from "bun:test"

it.each([
  { kind: "named export", legacy: false, exported: "emailLayer" },
  { kind: "legacy property", legacy: true, exported: "" },
  { kind: "no declaration", legacy: false, exported: "" },
  {
    kind: "invalid export",
    legacy: false,
    exported: "undefined",
    error: "must be an Effect Layer",
  },
  {
    kind: "conflicting declarations",
    legacy: true,
    exported: "emailLayer",
    error:
      "Both NotificationEmailLayer and the deprecated Organisation.notificationEmailLayer are set",
  },
])("loads notification email: $kind", async (scenario) => {
  const directory = await mkdtemp(join(tmpdir(), "pf-org-email-"))
  const source = join(directory, "src")
  const entrypoint = join(source, "index.ts")
  try {
    await mkdir(source)
    await writeFile(
      entrypoint,
      `
        import { Layer, Effect } from ${JSON.stringify(import.meta.resolve("effect"))}
        import { EmailSender, NotificationDeliveryConfig } from ${JSON.stringify(import.meta.resolve("@processfocus/runtime"))}
        import { Organisation } from ${JSON.stringify(import.meta.resolve("./organisation"))}
        export const Configuration = { version: 1, groups: [] }
        export const emailLayer = Layer.merge(
          Layer.succeed(EmailSender, { send: () => Effect.succeed(undefined) }),
          Layer.succeed(NotificationDeliveryConfig, {
            getFrontendBaseUrl: () => "http://localhost",
            getEnvironment: () => undefined,
            getSenderIdentity: () => ({ email: "sender@example.test" }),
          }),
        )
        export const org = new Organisation({
          name: "Test",
          ${scenario.legacy ? "notificationEmailLayer: () => emailLayer," : ""}
        })
        ${scenario.exported ? `export const NotificationEmailLayer = ${scenario.exported}` : ""}
      `,
    )

    const warnings: unknown[] = []
    const logger = Logger.layer([
      Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") warnings.push(message)
      }),
    ])
    const fileSystem = Layer.succeed(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        exists: (path) => Effect.succeed(path === entrypoint),
      }),
    )
    const result = await Effect.runPromise(
      OrganisationProvider.pipe(
        Effect.provide(OrganisationProviderFromPath(directory)),
        Effect.provide(Layer.merge(fileSystem, logger)),
        Effect.result,
      ),
    )
    if (scenario.error !== undefined) {
      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        expect(result.failure).toBeInstanceOf(OrganisationLoadError)
        expect(result.failure.message).toContain(scenario.error)
      }
      expect(warnings).toEqual([])
    } else {
      expect(Result.isSuccess(result)).toBe(true)
      if (Result.isSuccess(result)) {
        const expected =
          scenario.legacy || scenario.exported
            ? (await import(entrypoint)).emailLayer
            : undefined
        expect(result.success.notificationEmailLayer).toBe(expected)
      }
      expect(warnings).toEqual(
        scenario.legacy
          ? [
              expect.arrayContaining([
                expect.stringContaining(
                  "Export a plain NotificationEmailLayer",
                ),
              ]),
            ]
          : [],
      )
    }
  } finally {
    await cleanupTempPath(directory)
  }
})
