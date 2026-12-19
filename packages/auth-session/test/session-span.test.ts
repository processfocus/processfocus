import { sessionSpanAttributes } from "../src/lib/session-span"
import { expect, test } from "bun:test"

const session = {
  userId: "usr-123",
  orgUnitId: "ou-1",
  orgUnitPath: "/Operations",
  email: "user@example.com",
  by: "owner@example.com",
  name: "Example User",
  picture: "https://example.com/photo",
  accessToken: "secret",
  roles: ["/Operations/Manager"],
}

test("span identity only includes the PF user and org unit", () => {
  expect(sessionSpanAttributes(session)).toEqual({
    "enduser.id": "usr-123",
    "pf.org_unit.id": "ou-1",
    "pf.org_unit.path": "/Operations",
  })
  expect(
    sessionSpanAttributes({
      ...session,
      orgUnitId: session.email,
      orgUnitPath: `/${session.email}`,
    }),
  ).toEqual({ "enduser.id": "usr-123" })
})

test("no identity or org context for missing, system or email identities", () => {
  expect(sessionSpanAttributes({})).toEqual({})
  for (const userId of ["SYSTEM", session.email, "usr-user@example.com"])
    expect(sessionSpanAttributes({ ...session, userId })).toEqual({})
})
