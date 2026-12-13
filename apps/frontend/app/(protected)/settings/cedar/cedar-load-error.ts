import "server-only"
import { ClientError } from "graphql-request"
import type { TFunction } from "i18next"

export function cedarLoadError(
  t: TFunction,
  source: "schema" | "handbook",
  error: unknown,
) {
  if (error instanceof ClientError) {
    const { status, errors } = error.response
    console.error("Cedar load failed", {
      source,
      status,
      errors: errors?.map(({ message, extensions, path }) => ({
        message,
        code: extensions?.["code"],
        path,
      })),
    })
    if (errors?.some((item) => item.extensions?.["code"] === "NotAuthorized"))
      return t("Not authorised")
  } else {
    console.error("Cedar load failed", { source, error })
  }
  return source === "schema"
    ? t("Failed to load Cedar schema")
    : t("Failed to build handbook")
}
