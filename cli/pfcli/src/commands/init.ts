import { readFileSync, writeFileSync } from "node:fs"
import * as path from "node:path"
import { Cause, Console, Effect, FileSystem, Schema } from "effect"
import {
  DEFAULT_OAUTH_PROVIDER_SCOPES,
  OAUTH_PROVIDER_NAMES,
  type OAuthProviderName,
} from "@pf/auth-config"
import { InitError } from "../errors"
import {
  CLI_ORGANISATION_RUNTIME_DEPENDENCIES,
  CLI_ORGANISATION_SDK_VERSION,
} from "../package-metadata"
import { runImport } from "./import"

export const SUPPORTED_PROVIDERS = [...OAUTH_PROVIDER_NAMES, "passkey"] as const

const isSupportedProvider = (
  provider: string,
): provider is (typeof SUPPORTED_PROVIDERS)[number] =>
  SUPPORTED_PROVIDERS.some((supported) => supported === provider)

/**
 * Template content for src/index.ts
 */
const INDEX_TS = `export * from "./org"
`

const AGENTS_MD = `When defining or changing a Process Focus organisation, process, form, or rule, read \`node_modules/processfocus/AGENTS.md\` for guidance and examples matching the installed version.
`

const EFFECT_VERSION = "4.1.4"
const DRIZZLE_KIT_VERSION = "^1.0.0-rc.4-ca0f029"
const scaffoldAdminInvitationId = "admin"
const JsonObject = Schema.Record(Schema.String, Schema.Unknown)

const toLiteral = (value: string) => JSON.stringify(value)

const shellQuote = (value: string) =>
  /^[a-zA-Z0-9_./:-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`

const providerEnvVar = (provider: OAuthProviderName, suffix: string) =>
  `${provider.replace(/[^a-z0-9]/gi, "_").toUpperCase()}_${suffix}`

const providerDisplayName = (provider: OAuthProviderName) =>
  provider
    .split(/[-_]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")

const makeProviderConfig = (providers: readonly OAuthProviderName[]) => {
  const entries = providers.map((provider) => {
    return `  ${provider}: {
    clientID: yield* authenticationConfiguration.fields[${toLiteral(providerEnvVar(provider, "CLIENT_ID"))}].config,
    clientSecret: yield* authenticationConfiguration.fields[${toLiteral(providerEnvVar(provider, "CLIENT_SECRET"))}].config,
    scopes: [${DEFAULT_OAUTH_PROVIDER_SCOPES[provider].map(toLiteral).join(", ")}],
  },`
  })

  return `{
${entries.join("\n")}
}`
}

const makeIdentityProviderComment = (
  providers: readonly OAuthProviderName[],
) => {
  if (providers.length === 1) {
    const provider = providers[0]

    if (provider === undefined) {
      return `/*
 * Identity providers handle how people prove who they are when logging in.
 *
 * In this example, the configured identity providers confirm who each person
 * is and share basic profile information such as their email address.
 */`
    }

    return `/*
 * Identity providers handle how people prove who they are when logging in.
 *
 * In this example, ${providerDisplayName(provider)} is the identity provider.
 * It confirms who the person is and shares basic profile information such as
 * their email address.
 */`
  }

  return `/*
 * Identity providers handle how people prove who they are when logging in.
 *
 * In this example, the configured identity providers confirm who each person
 * is and share basic profile information such as their email address.
 */`
}

const makeAuthenticationConfig = (
  orgName: string,
  oauthProviders: readonly OAuthProviderName[],
  passkeyEnabled: boolean,
) => {
  const passkey = `passkey: { rpName: ${toLiteral(orgName)} },`
  if (oauthProviders.length === 0) {
    return `export const Configuration = { version: 1, groups: [] } as const

export const configureOrg = Effect.sync(() => {
  new AuthenticationConfig(org, "auth", {
    inviteOnly: true,
    ${passkey}
  })
  return org
})`
  }

  return `const authenticationConfiguration = {
  owner: ${toLiteral(orgName)}, target: "authentication", rules: [],
  fields: {
${oauthProviders
  .flatMap((provider) =>
    ["CLIENT_ID", "CLIENT_SECRET"].map((suffix) => {
      const key = toLiteral(providerEnvVar(provider, suffix))
      return `    ${key}: configurationField(${key}, Config.String(${key}), { secret: ${suffix === "CLIENT_SECRET"} }),`
    }),
  )
  .join("\n")}
  },
}
export const Configuration = { version: 1, groups: [authenticationConfiguration] } satisfies ConfigurationContract

${makeIdentityProviderComment(oauthProviders)}
export const configureOrg: Effect.Effect<Organisation, Config.ConfigError> = Effect.gen(function* () {
const identityProviders: AuthenticationConfigProps["identityProviders"] = ${makeProviderConfig(oauthProviders)}

new AuthenticationConfig(org, "auth", {
  inviteOnly: true,
  identityProviders,${passkeyEnabled ? `\n  ${passkey}` : ""}
  secretClients: {},
})
return org
})`
}

const makePackageJson = (packageName: string) =>
  `${JSON.stringify(
    {
      name: packageName,
      version: "0.0.1",
      private: true,
      type: "module",
      processfocus: { scaffoldAdminInvitationId },
      scripts: {
        dev: "pf-runtime-local --dev --org .",
        build: "pf-runtime-local --build --org .",
        start: "pf-runtime-local --org .",
      },
      dependencies: {
        ...CLI_ORGANISATION_RUNTIME_DEPENDENCIES,
        "@processfocus/runtime-local": CLI_ORGANISATION_SDK_VERSION,
        effect: EFFECT_VERSION,
        processfocus: CLI_ORGANISATION_SDK_VERSION,
      },
      devDependencies: {
        "@processfocus/cli": CLI_ORGANISATION_SDK_VERSION,
        "drizzle-kit": DRIZZLE_KIT_VERSION,
      },
    },
    null,
    2,
  )}
`

/**
 * Starter form definitions in src/forms/todo-forms.ts
 */
const TODO_FORMS_TS = `import { Schema as ES } from "effect"
import { FormLabel } from "processfocus/forms"

export const createTodoForm = ES.Struct({
  title: ES.String.annotate({ [FormLabel]: "Title" }),
  description: ES.String.annotate({ [FormLabel]: "Description" }),
})
export const completeTodoForm = ES.Struct({})
`

const TODO_TS = `import { createTodoForm, completeTodoForm } from "../forms/todo-forms"
import { Form, type OrgUnit, Process, type Role } from "processfocus"

export class Todo extends Process {
  constructor(
    scope: OrgUnit,
    id: string,
    employeeRole: Role,
    managerRole: Role,
  ) {
    super(scope, id, {
      name: "Todo",
      purpose: "Simple task management process",
    })

    /*
     * This process flow has two steps.
     *
     * First, an employee creates a todo. Then a manager completes and
     * acknowledges it. The flow carries the submitted title to the manager's
     * To-Do card.
     */
    const create_todo = new Form(this, "Create todo", {
      name: "Create new todo",
      form: createTodoForm,
      browser: { entrypoint: "src/forms/todo-forms.ts", exportName: "createTodoForm" },
      role: employeeRole,
    })

    const flow = this.start(create_todo)
    const complete_todo = new Form(flow, "Complete todo", {
      name: "Complete and acknowledge",
      form: completeTodoForm,
      browser: { entrypoint: "src/forms/todo-forms.ts", exportName: "completeTodoForm" },
      role: managerRole,
      summary: (state) => ({ Title: state.title }),
    })

    flow.end(complete_todo)
  }
}
`

/**
 * Template content for src/org.ts
 */
const ORG_TS = (
  orgName: string,
  orgAcronym: string,
  timeZone: string,
  oauthProviders: readonly OAuthProviderName[],
  passkeyEnabled: boolean,
  adminEmail: string,
) => {
  const hasOAuth = oauthProviders.length > 0
  const configurationImport = hasOAuth
    ? 'import { configurationField, type ConfigurationContract } from "@processfocus/runtime"\n'
    : ""
  return `import { ${hasOAuth ? "Config, " : ""}Effect } from "effect"
${configurationImport}import {
  AuthenticationConfig,${hasOAuth ? "\n  type AuthenticationConfigProps," : ""}
  PoliciesConfig,
} from "processfocus/auth"
import {
  type BusinessCalendarConfig,
  NZ_HOLIDAYS,
  Saturday,
  Sunday,
  Weekdays,
} from "processfocus/calendar"
import { Invitation, OrgUnit, Organisation, Role } from "processfocus"
import { Todo } from "./processes/todo"

const weekdaySchedule = Weekdays.map((day) => ({
  day,
  ranges: [{ open: { hour: 8, minute: 30 }, close: { hour: 17, minute: 0 } }],
}))

/*
 * The business calendar defines when your organisation is considered to be
 * working.
 *
 * Process Focus uses it for due dates, scheduling, and other time-based
 * calculations. That means weekends, holidays, and working hours are handled
 * consistently everywhere.
 *
 * For example, if you schedule something 2 days from now, that means
 * 2 business days according to this business calendar.
 */
const businessCalendar: BusinessCalendarConfig = {
  weeklySchedule: weekdaySchedule,
  holidays: NZ_HOLIDAYS,
  exceptions: [],
  nonWorkingDays: [Saturday, Sunday],
  periods: [],
  startDayOfWeek: Sunday,
}

export const org = new Organisation({
  name: ${toLiteral(orgName)},
  acronym: ${toLiteral(orgAcronym)},
  timeZone: ${toLiteral(timeZone)},
  businessCalendar,
})

/*
 * Roles describe the responsibilities people can have in your organisation.
 *
 * People are assigned roles, and processes use those roles to decide who can
 * start work, review work, approve work, or administer the system.
 */
export const employee = new Role(org, "Employee", { name: "Employee" })
export const administrator = new Role(org, "Administrator", {
  name: "Administrator",
})

/*
 * Org units model the structure of your organisation.
 *
 * They can represent departments, teams, regions, or other parts of the
 * business. Roles and processes can then be attached to the right part of the
 * organisation.
 */
const operations = new OrgUnit(org, "operations", {
  name: "Operations",
  type: "department",
})
const operations_manager = new Role(operations, "Manager", {
  name: "Manager",
})

/*
 * This creates your first process in the Operations department.
 *
 * A process models a repeatable piece of business work. In this example, the
 * process is a simple todo flow with one person creating work and another
 * person completing it.
 */
new Todo(operations, "todo", employee, operations_manager)

${makeAuthenticationConfig(orgName, oauthProviders, passkeyEnabled)}

/*
 * Policies control authorisation: what people are allowed to do after they
 * have logged in.
 *
 * These policy files let you customise access rules for your organisation,
 * such as who may view, manage, or approve different kinds of work.
 */
new PoliciesConfig(org, "policies", {
  policyFiles: ["cedar/custom.cedar"],
})

/*
 * An invitation allows the person with this email address to log in.
 *
 * When this person accepts the invitation, Process Focus assigns them the
 * Employee and Administrator roles.
 */
new Invitation(org, ${toLiteral(scaffoldAdminInvitationId)}, {
  email: ${toLiteral(adminEmail)},
  roles: [employee, administrator],
})
`
}

/**
 * Template content for drizzle.config.ts
 */
const DRIZZLE_CONFIG_TS = `import { pathToFileURL } from "node:url"
import { defineConfig } from "drizzle-kit"

const dbPath = process.env.SQLITE_DATABASE_PATH
if (!dbPath) {
  throw new Error(
    "SQLITE_DATABASE_PATH environment variable is required.\\n" +
      "Please set it to the path of your SQLite database file.\\n" +
      "Example: export SQLITE_DATABASE_PATH=/path/to/database.db",
  )
}

// Parse the URL to determine protocol
// If no protocol, treat as file path
let parsedUrl: URL
try {
  parsedUrl = new URL(dbPath)
} catch {
  // Not a valid URL, treat as file path
  parsedUrl = pathToFileURL(dbPath)
}

const dbUrl = parsedUrl.href

// Use "turso" dialect for remote Turso databases (libsql://),
// "sqlite" for local files (file://)
const isRemote = parsedUrl.protocol === "libsql:"
const dialect = isRemote ? "turso" : "sqlite"
let authToken: string | undefined
if (isRemote) {
  authToken = process.env.TURSO_AUTH_TOKEN
  if (!authToken) {
    throw new Error("TURSO_AUTH_TOKEN is required for remote Turso databases")
  }
}

export default defineConfig({
  schema: "./src/schema/schema.ts",
  out: "./drizzle",
  dialect,
  // Use separate table to avoid collisions with core schema migrations
  migrations: { table: "__drizzle_migrations_org" },
  dbCredentials: {
    url: dbUrl,
    ...(authToken && { authToken }),
  },
})
`

/**
 * Template content for cedar/custom.cedar
 */
const CUSTOM_CEDAR = (
  adminEmail: string,
) => `// ${adminEmail} can request the Administrator role
permit (
    principal == PF::ProviderUser::${toLiteral(adminEmail)},
    action == PF::Action::"requestRole",
    resource == PF::Role::"/Administrator"
);

// Administrators can complete any step
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"complete",
    resource is PF::Step
);

// Administrators can administer users
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"administerUsers",
    resource is PF::Application
);

// Administrators can administer OAuth providers
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"administerOAuthProviders",
    resource is PF::Application
);

// Administrators can view process state (debugging feature)
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"showProcessState",
    resource is PF::Application
);

// Administrators can view combined authorisation policies and schema.
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"viewAuthorization",
    resource is PF::Application
);

// Administrators can restart any execution
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"restart",
    resource is PF::Execution
);
`

/**
 * Get the system's timezone
 */
const getSystemTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return "UTC"
  }
}

const installDependencies = (orgPath: string) =>
  Effect.gen(function* () {
    const packageJsonPath = path.join(orgPath, "package.json")
    const originalPackageJson = readFileSync(packageJsonPath, "utf8")
    const sdkOverride = process.env["PFCLI_INIT_SDK_OVERRIDE"]
    const runtimeOverride = process.env["PFCLI_INIT_RUNTIME_OVERRIDE"]
    const overrides = Object.fromEntries(
      [
        ["processfocus", sdkOverride],
        ["@processfocus/runtime", runtimeOverride],
        [
          "@processfocus/runtime-local",
          process.env["PFCLI_INIT_LOCAL_RUNTIME_OVERRIDE"],
        ],
        ["@processfocus/cli", process.env["PFCLI_INIT_CLI_OVERRIDE"]],
        [
          "@processfocus/cloud-deploy",
          process.env["PFCLI_INIT_CLOUD_DEPLOY_OVERRIDE"],
        ],
        [
          "@processfocus/hosting-contract",
          process.env["PFCLI_INIT_HOSTING_CONTRACT_OVERRIDE"],
        ],
      ].filter(([, value]) => value !== undefined),
    )
    const hasPackageOverrides = Object.keys(overrides).length > 0

    const result = yield* Effect.try({
      try: () => {
        try {
          if (hasPackageOverrides) {
            const packageJson = Schema.decodeUnknownSync(JsonObject)(
              JSON.parse(originalPackageJson),
            )
            const packageJsonWithOverride = {
              ...packageJson,
              overrides,
            }
            writeFileSync(
              packageJsonPath,
              `${JSON.stringify(packageJsonWithOverride, null, 2)}\n`,
            )
          }
          return Bun.spawnSync(["bun", "install"], {
            cwd: orgPath,
            stderr: "pipe",
            stdout: "pipe",
          })
        } finally {
          if (hasPackageOverrides) {
            writeFileSync(packageJsonPath, originalPackageJson)
          }
        }
      },
      catch: (cause) =>
        new InitError({
          message: `Failed to install dependencies in ${orgPath}`,
          cause,
        }),
    })

    if (result.exitCode !== 0) {
      const decoder = new TextDecoder()
      const stderr = decoder.decode(result.stderr).trim()
      const stdout = decoder.decode(result.stdout).trim()
      return yield* new InitError({
        message:
          stderr || stdout
            ? `bun install failed in ${orgPath}: ${stderr || stdout}`
            : `bun install failed in ${orgPath} with exit code ${result.exitCode}`,
      })
    }
  })

/**
 * Init command - scaffolds a new organisation directory with template files.
 *
 * Steps:
 * 1. Validate directory (must not exist OR be empty)
 * 2. Create directory structure
 * 3. Write template files
 * 4. Import the org so the default database and frontend JWT exist
 *
 * @param orgPath - Path to organisation directory to create
 */
export const runInit = (
  orgPath: string,
  providers: readonly string[],
  adminEmail: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (providers.length === 0) {
      return yield* new InitError({
        message: `At least one --identity-provider must be supplied. Available providers: ${SUPPORTED_PROVIDERS.join(", ")}`,
      })
    }

    if (!adminEmail.includes("@") || adminEmail.trim().length === 0) {
      return yield* new InitError({
        message: "A valid --email address is required.",
      })
    }

    if (!providers.every(isSupportedProvider)) {
      return yield* new InitError({
        message: `Unsupported provider(s): ${providers.filter((provider) => !isSupportedProvider(provider)).join(", ")}`,
      })
    }

    const oauthProviders = providers.filter(
      (provider) => provider !== "passkey",
    )
    const passkeyEnabled = providers.includes("passkey")

    const cwd = process.cwd()
    const absolutePath = path.resolve(cwd, orgPath)
    const dirName = path.basename(absolutePath)
    const packageName = dirName.toLowerCase().replace(/[^a-z0-9-_]/g, "-")

    // Derive org name and acronym from directory name
    const orgName = dirName
      .split("-")
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
      .join(" ")
    const orgAcronym = dirName
      .split("-")
      .map((s) => s.charAt(0).toUpperCase())
      .join("")

    const timeZone = getSystemTimeZone()

    const exists = yield* fs.exists(absolutePath)

    if (exists) {
      const entries = yield* fs.readDirectory(absolutePath).pipe(
        Effect.mapError(
          (error) =>
            new InitError({
              message: `Failed to read directory: ${absolutePath}`,
              cause: error,
            }),
        ),
      )

      if (entries.length > 0) {
        return yield* new InitError({
          message: `Directory is not empty: ${absolutePath}`,
        })
      }
    }

    yield* Console.log(`Initialising ${orgName} in ${absolutePath}\n`)
    let phase = "Creating project files"
    yield* Effect.gen(function* () {
      yield* Console.log(`[1/4] ${phase}...`)
      for (const directory of [
        "src/processes",
        "src/forms",
        "src/lists",
        "cedar",
      ]) {
        yield* fs.makeDirectory(path.join(absolutePath, directory), {
          recursive: true,
        })
      }

      const orgSource = "src/org.ts"
      for (const [file, content] of [
        ["AGENTS.md", AGENTS_MD],
        ["src/index.ts", INDEX_TS],
        ["src/processes/todo.ts", TODO_TS],
        ["src/forms/todo-forms.ts", TODO_FORMS_TS],
        [
          orgSource,
          ORG_TS(
            orgName,
            orgAcronym,
            timeZone,
            oauthProviders,
            passkeyEnabled,
            adminEmail,
          ),
        ],
        ["cedar/custom.cedar", CUSTOM_CEDAR(adminEmail)],
        ["drizzle.config.ts", DRIZZLE_CONFIG_TS],
        ["package.json", makePackageJson(packageName)],
      ] as const) {
        yield* fs.writeFileString(path.join(absolutePath, file), content)
      }

      phase = "Installing dependencies with Bun"
      yield* Console.log(`[2/4] ${phase}...`)
      yield* installDependencies(absolutePath)

      phase = "Building organisation"
      yield* Console.log(`[3/4] ${phase}...`)
      yield* runImport(absolutePath, {
        onInitImportStart: (databasePath) => {
          phase = "Importing organisation"
          const displayPath = path.isAbsolute(databasePath)
            ? path.relative(absolutePath, databasePath)
            : databasePath
          return Console.log(`[4/4] ${phase} into ${displayPath}...`)
        },
      })

      const oauthNames = oauthProviders.map(providerDisplayName)
      const signInMethods = [
        ...(passkeyEnabled ? ["Passkey"] : []),
        ...oauthNames,
      ]
      yield* Console.log(
        `      ${signInMethods.join(" and ")} sign-in configured for local development.`,
      )

      const nextSteps = [
        `\n✅ ${orgName} is ready.`,
        `   Start editing in ${orgSource}.`,
        "",
        "Next steps:",
      ]
      const relativePath = path.relative(cwd, absolutePath)
      if (relativePath) {
        const directory = `${relativePath.split(path.sep).join("/")}/`
        const quotedDirectory = shellQuote(directory)
        const simpleName =
          relativePath === dirName &&
          !directory.startsWith("-") &&
          quotedDirectory === directory
        const cdPath =
          simpleName ||
          path.isAbsolute(relativePath) ||
          directory.startsWith("../")
            ? quotedDirectory
            : shellQuote(`./${directory}`)
        nextSteps.push(`  cd ${cdPath}`)
      }
      nextSteps.push("  bun run dev", "")

      if (passkeyEnabled) {
        const passkeySetup =
          oauthNames.length === 0
            ? `On the first interactive run, your browser will open the registration page. Click Create passkey to register a passkey for ${adminEmail}.`
            : `On the first interactive run, answer yes when asked to set up a passkey for ${adminEmail}. When the registration page opens, click Create passkey.`
        nextSteps.push(passkeySetup)
      }
      if (oauthNames.length > 0) {
        nextSteps.push(
          `Use ${oauthNames.join(" or ")} to sign in to the Dashboard as ${adminEmail}.`,
        )
      }
      yield* Console.log(nextSteps.join("\n"))
    }).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          new InitError({
            message: `${phase} failed`,
            cause: Cause.squash(cause),
          }),
      ),
    )
  })
