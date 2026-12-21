export const TURSO_LOGICAL_DUMP_PATH = "/dump"
export const TURSO_LOGICAL_DUMP_PREFIX_INSPECT_BYTES = 4096
export const TURSO_LOGICAL_DUMP_SUFFIX_INSPECT_BYTES = 256

const plausibleSqlDumpPrefix =
  /^\s*(?:--[^\n]*\n\s*)*(?:PRAGMA|BEGIN|CREATE|INSERT|DELETE|UPDATE|COMMIT|REPLACE|DROP|ALTER)\b/iu
const plausibleSqlDumpSuffix = /\bCOMMIT\s*;\s*$/iu

export class TursoDatabaseUrlError extends Error {
  override readonly name = "TursoDatabaseUrlError"

  constructor() {
    super(
      "Turso database URL must be a bare libsql: host URL with no credentials, non-root path, query, or fragment",
    )
  }
}

const parseTursoLibsqlUrl = (sourceUrl: string): URL => {
  try {
    const url = new URL(sourceUrl)
    if (
      url.protocol === "libsql:" &&
      url.hostname.length > 0 &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      (url.pathname === "" || url.pathname === "/") &&
      url.search === "" &&
      url.hash === ""
    ) {
      return url
    }
  } catch {
    // Fall through to one sanitized error because the input may contain a
    // credential-bearing URL.
  }

  throw new TursoDatabaseUrlError()
}

/** Canonicalize a Console/Turso libsql URL without retaining a root slash. */
export const canonicalTursoLibsqlUrl = (sourceUrl: string): string => {
  const url = parseTursoLibsqlUrl(sourceUrl)
  return `libsql://${url.host.toLowerCase()}`
}

/** Convert a canonical Turso libsql URL to the equivalent HTTPS origin. */
export const httpsUrlFromTursoLibsqlUrl = (sourceUrl: string): string => {
  const url = parseTursoLibsqlUrl(sourceUrl)
  return `https://${url.host.toLowerCase()}`
}

/** Convert a canonical Turso libsql URL to its authenticated dump endpoint. */
export const httpsDumpUrlFromTursoLibsqlUrl = (sourceUrl: string): string =>
  `${httpsUrlFromTursoLibsqlUrl(sourceUrl)}${TURSO_LOGICAL_DUMP_PATH}`

export const isPlausibleTursoSqlDumpPrefix = (
  firstBytes: Uint8Array,
): boolean => {
  if (firstBytes.byteLength === 0) {
    return false
  }
  const length = Math.min(
    firstBytes.byteLength,
    TURSO_LOGICAL_DUMP_PREFIX_INSPECT_BYTES,
  )
  return plausibleSqlDumpPrefix.test(
    new TextDecoder().decode(firstBytes.subarray(0, length)),
  )
}

export const isPlausibleTursoSqlDumpSuffix = (
  lastBytes: Uint8Array,
): boolean => {
  if (lastBytes.byteLength === 0) {
    return false
  }
  const start = Math.max(
    0,
    lastBytes.byteLength - TURSO_LOGICAL_DUMP_SUFFIX_INSPECT_BYTES,
  )
  return plausibleSqlDumpSuffix.test(
    new TextDecoder().decode(lastBytes.subarray(start)),
  )
}

const TURSO_INTERNAL_OBJECT_TARGET = `["']?__turso_internal_[A-Za-z0-9_]+`

const TURSO_INTERNAL_STATEMENT_PATTERNS: ReadonlyArray<RegExp> = [
  new RegExp(
    String.raw`^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?` +
      TURSO_INTERNAL_OBJECT_TARGET,
    "iu",
  ),
  new RegExp(
    String.raw`^INSERT\s+INTO\s+` + TURSO_INTERNAL_OBJECT_TARGET,
    "iu",
  ),
  new RegExp(
    String.raw`^DELETE\s+FROM\s+` + TURSO_INTERNAL_OBJECT_TARGET,
    "iu",
  ),
  new RegExp(String.raw`^UPDATE\s+` + TURSO_INTERNAL_OBJECT_TARGET, "iu"),
  new RegExp(
    String.raw`^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?` +
      TURSO_INTERNAL_OBJECT_TARGET,
    "iu",
  ),
]

const isTursoInternalSchemaOrMutationStatement = (
  statementStart: string,
): boolean =>
  TURSO_INTERNAL_STATEMENT_PATTERNS.some((pattern) =>
    pattern.test(statementStart.trimStart()),
  )

type SqlLexicalState =
  | "backtickIdentifier"
  | "blockComment"
  | "bracketIdentifier"
  | "doubleQuotedIdentifier"
  | "lineComment"
  | "normal"
  | "singleQuotedString"

interface SqlLineScan {
  readonly state: SqlLexicalState
  readonly statementEnd: number | undefined
}

const scanSqlLine = (
  line: string,
  initialState: SqlLexicalState,
  start = 0,
  endOfLine = true,
): SqlLineScan => {
  let state = initialState

  for (let index = start; index < line.length; index += 1) {
    const character = line[index]
    const next = line[index + 1]

    switch (state) {
      case "lineComment":
        return {
          state: endOfLine ? "normal" : "lineComment",
          statementEnd: undefined,
        }
      case "normal":
        if (character === "-" && next === "-") {
          state = "lineComment"
          break
        }
        if (character === "/" && next === "*") {
          state = "blockComment"
          index += 1
        } else if (character === "'") {
          state = "singleQuotedString"
        } else if (character === '"') {
          state = "doubleQuotedIdentifier"
        } else if (character === "`") {
          state = "backtickIdentifier"
        } else if (character === "[") {
          state = "bracketIdentifier"
        } else if (character === ";") {
          return { state: "normal", statementEnd: index + 1 }
        }
        break
      case "singleQuotedString":
        if (character === "'" && next === "'") {
          index += 1
        } else if (character === "'") {
          state = "normal"
        }
        break
      case "doubleQuotedIdentifier":
        if (character === '"' && next === '"') {
          index += 1
        } else if (character === '"') {
          state = "normal"
        }
        break
      case "backtickIdentifier":
        if (character === "`" && next === "`") {
          index += 1
        } else if (character === "`") {
          state = "normal"
        }
        break
      case "bracketIdentifier":
        if (character === "]") {
          state = "normal"
        }
        break
      case "blockComment":
        if (character === "*" && next === "/") {
          state = "normal"
          index += 1
        }
        break
    }
  }

  return { state, statementEnd: undefined }
}

// Inspect only the start of each semicolon-delimited fragment. In a trigger,
// SQLite requires a separate END; after the last body statement (so a CASE
// expression ending in END does not close the trigger).
const trivia = /(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)/u.source
const leadingTrivia = new RegExp(`^${trivia}*`, "u")
const triggerStart = new RegExp(
  String.raw`^CREATE${trivia}+(?:TEMP(?:ORARY)?${trivia}+)?TRIGGER\b`,
  "iu",
)
const triggerEnd = /^END\b/iu

/** Emit complete user statements without buffering a whole multi-statement line. */
export const streamTursoSqlStatements = async (
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  emit: (statement: string) => void,
): Promise<void> => {
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let state: SqlLexicalState = "normal"
  let fragment = ""
  let trigger = ""

  const consumeLine = (line: string, endOfLine = true) => {
    let start = 0
    while (start < line.length) {
      const scan = scanSqlLine(line, state, start, endOfLine)
      state = scan.state
      if (scan.statementEnd === undefined) {
        fragment += line.slice(start)
        return
      }
      fragment += line.slice(start, scan.statementEnd)
      start = scan.statementEnd
      const sql = fragment.replace(leadingTrivia, "")
      if (trigger) {
        trigger += fragment
        if (triggerEnd.test(sql)) {
          emit(trigger)
          trigger = ""
        }
      } else if (triggerStart.test(sql)) {
        trigger = sql
      } else if (!isTursoInternalSchemaOrMutationStatement(sql)) {
        emit(sql)
      }
      fragment = ""
    }
  }

  let pending = ""
  for await (const chunk of chunks) {
    const text = decoder.decode(chunk, { stream: true })
    let start = 0
    for (
      let end = text.indexOf("\n");
      end !== -1;
      end = text.indexOf("\n", start)
    ) {
      consumeLine(pending + text.slice(start, end + 1))
      pending = ""
      start = end + 1
    }
    // A semicolon cannot bisect a two-character quote or comment delimiter.
    // The scanner decides whether it actually ends a statement.
    const lastSemicolon = text.lastIndexOf(";")
    if (lastSemicolon >= start) {
      consumeLine(pending + text.slice(start, lastSemicolon + 1), false)
      pending = ""
      start = lastSemicolon + 1
    }
    pending += text.slice(start)
  }
  consumeLine(pending + decoder.decode())
  if (trigger || fragment.replace(leadingTrivia, "").trim()) {
    throw new Error("Incomplete Turso dump statement")
  }
}

/**
 * Remove Turso-owned table schema and mutations while preserving user SQL,
 * `sqlite_sequence`, and values that merely mention an internal object name.
 */
export const filterTursoInternalStatements = (sql: string): string => {
  const lines = sql.split(/\r?\n/u)
  const filtered: Array<string> = []
  let skippingStatement = false
  let lexicalState: SqlLexicalState = "normal"

  for (const line of lines) {
    if (skippingStatement) {
      const scan = scanSqlLine(line, lexicalState)
      lexicalState = scan.state
      if (scan.statementEnd !== undefined) {
        skippingStatement = false
        lexicalState = "normal"
      }
      continue
    }

    if (
      lexicalState === "normal" &&
      isTursoInternalSchemaOrMutationStatement(line)
    ) {
      const scan = scanSqlLine(line, lexicalState)
      lexicalState = scan.state
      if (scan.statementEnd === undefined) {
        skippingStatement = true
      } else {
        lexicalState = "normal"
      }
      continue
    }

    filtered.push(line)
    lexicalState = scanSqlLine(line, lexicalState).state
  }

  return filtered.join("\n")
}
