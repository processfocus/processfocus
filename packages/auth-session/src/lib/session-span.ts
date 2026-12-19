import type { Session } from "./subjects"

// Only pass verified identities. Never spread a session or audit data onto a span.
export function sessionSpanAttributes(
  identity: Partial<Pick<Session, "userId" | "orgUnitId" | "orgUnitPath">>,
): Record<string, string> {
  const { userId, orgUnitId, orgUnitPath } = identity
  if (!userId || !/^usr-[A-Za-z0-9_-]+$/.test(userId)) return {}

  const attributes: Record<string, string> = { "enduser.id": userId }
  if (orgUnitId && !orgUnitId.includes("@"))
    attributes["pf.org_unit.id"] = orgUnitId
  if (orgUnitPath && !orgUnitPath.includes("@"))
    attributes["pf.org_unit.path"] = orgUnitPath
  return attributes
}
