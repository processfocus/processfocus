// GitHub masks the step log, but does not mask files uploaded as artifacts.
const secretEnvNames = [
  "GOOGLE_CLIENT_SECRET",
  "SCHOOL_GOOGLE_CLIENT_SECRET",
  "PF_NX_CI_OTLP_BASIC_AUTH",
  "TURSO_CI_TEST_AUTH_TOKEN",
  "CI_PIPELINE_SECRET",
  "INTERNAL_API_SECRET",
  "FRONTEND_JWT_TOKEN",
] as const

const secrets = new Set<string>()
for (const name of secretEnvNames) {
  const value = process.env[name]
  if (!value) continue
  secrets.add(value)
  // Structured logs can already have JSON-escaped the value.
  secrets.add(JSON.stringify(value).slice(1, -1))
}
const otlpAuth = process.env["PF_NX_CI_OTLP_BASIC_AUTH"]?.trim()
if (otlpAuth) secrets.add(otlpAuth)
const longestFirst = [...secrets].sort((a, b) => b.length - a.length)

export const redactNxDiagnostics = (text: string): string => {
  for (const secret of longestFirst) text = text.replaceAll(secret, "***")
  return text
}
