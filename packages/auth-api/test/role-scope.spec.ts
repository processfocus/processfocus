import { Arbitrary, Option, Schema } from "effect"
import { it } from "@pf/bun-test"
import { decodeRoleScopes } from "../src/lib/role-scope"
import { expect } from "bun:test"

// Include a literal escape, a space and a plus in every path. URI components
// can only encode well-formed Unicode, unlike arbitrary JavaScript strings.
const path = Arbitrary.map(
  Arbitrary.schema(Schema.NonEmptyString),
  (name) => `/Tāmaki + %2F/${name.toWellFormed()}`,
)

it.prop(
  "decodes role paths exactly once and rejects the whole selection for one malformed role",
  [Arbitrary.array(path, { maxLength: 4 })],
  ([paths]) => {
    const scopes = [
      "openid",
      ...paths.map((p) => `role:${encodeURIComponent(p)}`),
      "profile",
    ]
    expect(decodeRoleScopes(scopes)).toEqual(Option.some(paths))
    for (const bad of ["", "%", "%ZZ", "%F0%9F"]) {
      expect(decodeRoleScopes([...scopes, `role:${bad}`])).toEqual(
        Option.none(),
      )
    }
  },
  { arbitrary: { runs: 1000, size: 100 } },
)
