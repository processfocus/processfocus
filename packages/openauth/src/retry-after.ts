const httpDateFormats = [
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Za-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/,
]

const rfc850Date =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-([A-Za-z]{3})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/

function parseHttpDate(value: string, now: number): number {
  const [, day, month, shortYear, time] = rfc850Date.exec(value) ?? []
  if (day && month && shortYear && time) {
    // HTTP resolves two-digit years to the latest date no more than 50 years
    // ahead, rather than using JavaScript's fixed century cutoff.
    const limit = new Date(now)
    const limitYear = limit.getUTCFullYear() + 50
    limit.setUTCFullYear(limitYear)
    const year = Math.floor(limitYear / 100) * 100 + Number(shortYear)
    const date = Date.parse(`${day} ${month} ${year} ${time} GMT`)
    return date > limit.getTime()
      ? Date.parse(`${day} ${month} ${year - 100} ${time} GMT`)
      : date
  }
  if (!httpDateFormats.some((format) => format.test(value))) return NaN
  // An obsolete asctime date has no explicit timezone; HTTP dates are UTC.
  return Date.parse(value.endsWith("GMT") ? value : `${value} GMT`)
}

/** The wait in milliseconds, or undefined for a missing or invalid header. */
export function retryAfterDelay(value: string | null): number | undefined {
  if (value === null) return undefined
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const now = Date.now()
  const date = parseHttpDate(value, now)
  if (!Number.isFinite(date)) return undefined
  return Math.max(0, date - now)
}
