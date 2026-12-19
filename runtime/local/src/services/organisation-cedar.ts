import { generatedStartPolicies } from "@pf/auth-config"
import {
  LocalCedarConfigHotReload,
  LocalCedarConfigStatic,
} from "@pf/auth-local-cedar"
import type { Organisation } from "@pf/process"

/** Model reload builds a fresh layer; file-only reloads keep this model's grants. */
export const organisationCedarConfig = (
  org: Organisation,
  policyPaths: readonly string[],
  schemaPaths: readonly string[],
) => {
  const generated = generatedStartPolicies(org)
  return policyPaths.length > 0
    ? LocalCedarConfigHotReload("/", policyPaths, schemaPaths, generated)
    : LocalCedarConfigStatic(undefined, schemaPaths, generated)
}
