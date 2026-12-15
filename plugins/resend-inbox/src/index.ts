import type { Organisation } from "@pf/process"
import { type InboxPlugin, inboxPlugin } from "./inbox"

export type { InboxBinding, InboxEmail, InboxPlugin } from "./inbox"

export const resendInboxes = (org: Organisation): InboxPlugin =>
  inboxPlugin(org)
