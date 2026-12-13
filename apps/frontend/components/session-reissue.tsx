"use client"

import { useEffect, useRef, useState } from "react"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { isSessionRefreshUnavailable } from "@/lib/auth/config"

type ReissueResult = "renewed" | "failed" | "throttled"

/** The protected layout renders only this boundary when live facts outpace its JWT. */
export function SessionReissue() {
  const t = usePlatformTranslator()
  const request = useRef<Promise<ReissueResult> | null>(null)
  const [result, setResult] = useState<ReissueResult | null>(null)
  useEffect(() => {
    let cancelled = false
    request.current ??= fetch("/api/auth/refresh", {
      method: "POST",
      credentials: "include",
    }).then(async (response) => {
      if (isSessionRefreshUnavailable(response)) return "throttled"
      const data: unknown = response.ok ? await response.json() : null
      return typeof data === "object" &&
        data !== null &&
        "success" in data &&
        data.success === true
        ? "renewed"
        : "failed"
    })
    void request.current
      .then((outcome) => {
        if (cancelled) return
        if (outcome === "renewed") {
          window.location.reload()
        } else {
          setResult(outcome)
        }
      })
      .catch(() => {
        if (!cancelled) setResult("failed")
      })
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <div role="status">
      {result === "failed" ? (
        <a href="/login">
          {t("Your session could not be renewed. Log in again.")}
        </a>
      ) : result === "throttled" ? (
        t(
          "Session verification is temporarily busy. Refresh this page to try again shortly.",
        )
      ) : (
        t("Renewing your session...")
      )}
    </div>
  )
}
