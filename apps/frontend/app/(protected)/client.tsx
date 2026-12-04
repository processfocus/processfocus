"use client"

import dynamic from "next/dynamic"
import { DashboardSkeleton } from "@/components/dashboard-skeleton"
import type { OutcomeSettings } from "@/lib/recent-outcomes"

// Only render this subtree on the client
const ClientIndex = dynamic(() => import("./client-index"), {
  ssr: false,
  loading: () => <DashboardSkeleton />,
})

export default function ClientPage(props: OutcomeSettings) {
  return <ClientIndex {...props} />
}
