const publicHosts = ["processfocus.com", "www.processfocus.com"]

if (import.meta.env.PROD && publicHosts.includes(location.hostname)) {
  const { default: posthog } = await import("posthog-js")
  posthog.init(import.meta.env.PUBLIC_POSTHOG_PROJECT_TOKEN, {
    api_host: import.meta.env.PUBLIC_POSTHOG_HOST,
    ui_host: "https://us.posthog.com",
    defaults: "2026-08-30",
    cookieless_mode: "always",
    person_profiles: "never",
    autocapture: false,
    disable_session_recording: true,
    disable_surveys: true,
    capture_pageview: true,
  })
}
