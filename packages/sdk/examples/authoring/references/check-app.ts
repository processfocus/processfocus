// From the root of a trusted starter, after pfcli build .:
// sdk="$(dirname "$(bun -p 'require.resolve("processfocus/AGENTS.md")')")"
// bun "$sdk/examples/authoring/references/check-app.ts"

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Context, Effect, Schema as S } from "effect"
import { type Organisation, isInvitation } from "processfocus"
import {
  FormDateInput,
  FormLookupInput,
  FormReadOnly,
  fieldAnnotation,
} from "processfocus/forms"
import { validateOrganisation } from "processfocus/testing"

const local = (path: string) => pathToFileURL(resolve(path)).href
const { org }: { org: Organisation } = await import(local("src/index.ts"))
assert.deepEqual(
  validateOrganisation(org),
  [],
  "Invalid flow; run validateOrganisation(org) for details",
)
type Entry = { stepPath: string; exportName: string; path: string }
const manifest: { forms: Entry[] } = JSON.parse(
  readFileSync("dist/browser-plugins.json", "utf8"),
)
// Check the actual exported browser schemas.
async function checkFields(
  path: string,
  fields: object,
  linked: readonly string[],
) {
  for (const key of Object.keys(fields)) {
    const field: unknown = Reflect.get(fields, key)
    if (!S.isSchema(field) || fieldAnnotation(field.ast, FormReadOnly)) continue
    const at = `${path}.${key}`
    const lookup = fieldAnnotation(field.ast, FormLookupInput)
    if (
      lookup &&
      typeof lookup === "object" &&
      !linked.includes(key) &&
      !("mode" in lookup)
    ) {
      console.warn(
        `${at}: default lookup. Reopen a draft with a value outside the first 20. Register setResolver for independent stored IDs. See public-api.md.`,
      )
    }
    if (
      fieldAnnotation(field.ast, FormDateInput) &&
      (await acceptsRollover(field))
    ) {
      throw new Error(
        `${at}: DateField accepted an impossible calendar day. See dates.ts and run check-dates.ts.`,
      )
    }
  }
}

async function acceptsRollover(field: S.Top) {
  // Browser schemas must be portable. Service-dependent and asynchronous
  // validation belong in the Form's server validator.
  const decode = S.decodeUnknownEffect(field)("2027-02-29")
  // Run the dynamically loaded export with precisely the services a browser
  // can supply: none. Dependency failures should surface here as defects.
  const standalone = Effect.runPromiseWith(
    Context.makeUnsafe<unknown>(new Map()),
  )
  const result = await standalone(Effect.result(decode))
  return result._tag === "Success"
}

async function checkExport(
  path: string,
  name: string,
  editable = true,
  linked: readonly string[] = [],
) {
  const entry = manifest.forms.find(
    (e) => e.stepPath === path && e.exportName === name,
  )
  assert(entry, `Missing browser export: ${path} (${name})`)
  const bundle = await import(local(`dist/${entry.path}`))
  const fields: unknown = bundle[name]?.fields
  assert(
    fields && typeof fields === "object",
    `Expected an exported Struct: ${path} (${name})`,
  )
  if (editable) await checkFields(path, fields, linked)
}
// Direct assignment narrows the default role grant. A separate permit, including
// the stock Administrator grant, can still allow someone else to complete it.
// These examples model ordinary provider users. A role name alone cannot model
// delegation or a contextual policy that needs additional entity attributes.
const staticPolicies = readdirSync("dist/cedar")
  .filter((n) => n.endsWith(".cedar"))
  .map((name) => readFileSync(`dist/cedar/${name}`, "utf8"))
  .join("\n")
// Use the app's CLI installation, including when Bun isolates its dependencies.
const requireCli = createRequire(
  Bun.resolveSync("@processfocus/cli/package.json", process.cwd()),
)
const { isAuthorized } = requireCli("@cedar-policy/cedar-wasm/nodejs")
const decodeDecision = S.decodeUnknownSync(
  S.Union([
    S.Struct({ type: S.Literal("failure"), errors: S.Array(S.Unknown) }),
    S.Struct({
      type: S.Literal("success"),
      response: S.Struct({
        decision: S.Literals(["allow", "deny"]),
        diagnostics: S.Struct({ errors: S.Array(S.Unknown) }),
      }),
    }),
  ]),
)
function allowed(value: unknown) {
  const result = decodeDecision(value)
  if (result.type === "failure") throw new Error(JSON.stringify(result.errors))
  // A denied decision with a policy evaluation error does not prove that a
  // restriction works. Contextual policies may need a richer fixture.
  const { decision, diagnostics } = result.response
  if (diagnostics.errors.length)
    throw new Error(
      `Cedar evaluation errors: ${JSON.stringify(diagnostics.errors)}`,
    )
  return decision === "allow"
}

const admin = "/Administrator"
type Task = { path: string; owner: string; start: boolean }

function canComplete(
  step: Task,
  roles: readonly string[],
  assignment?: "mine" | "another",
) {
  const principal = { type: "PF::ProviderUser", id: "example-user" }
  const resource = { type: "PF::Step", id: step.path }
  const role = (id: string) => ({ type: "PF::Role", id })
  const active = Array.from(new Set(roles), role)
  const assignedTo = {
    type: principal.type,
    id: assignment === "mine" ? principal.id : "someone-else",
  }
  const result = isAuthorized({
    principal,
    resource,
    action: { type: "PF::Action", id: "complete" },
    context: assignment ? { assignedTo: { __entity: assignedTo } } : {},
    policies: { staticPolicies },
    entities: [
      {
        uid: principal,
        attrs: { roles: active.map((__entity) => ({ __entity })) },
        parents: active,
      },
      {
        uid: resource,
        attrs: {
          role: { __entity: role(step.owner) },
          startsProcess: step.start,
        },
        parents: [],
      },
      ...Array.from(new Set([step.owner, ...roles]), (id) => ({
        uid: role(id),
        attrs: {},
        parents: [],
      })),
    ],
  })
  return allowed(result)
}

function checkAssigned(step: Task) {
  const { path, owner } = step
  if (!canComplete(step, [owner], "mine")) {
    console.warn(
      `${path}: ${owner} alone cannot complete its assigned task in this policy check.`,
    )
  }
  if (canComplete(step, [owner], "another")) {
    console.warn(
      `${path}: ${owner} can complete another person's task. Check custom grants.`,
    )
  }
  if (owner !== admin && canComplete(step, [admin], "another")) {
    console.warn(
      `${path}: Administrator can override direct assignment. Review the starter policy before rollout.`,
    )
  }
}

// Opt in only when a brief explicitly restricts completion, including
// Administrators. A person can be both the requester and an Administrator.
function checkPersonal(step: Task, invited: readonly string[][]) {
  const { path, owner } = step
  const profiles = [[owner], [admin], [owner, admin], ...invited]
  for (const roles of profiles) {
    const who = roles.join(", ")
    if (roles.includes(owner)) {
      assert(
        canComplete(step, roles, "mine"),
        `${path}: assignee with ${who} cannot complete their own task`,
      )
    }
    assert(
      !canComplete(step, roles, "another"),
      `${path}: ${who} can complete someone else's personal task`,
    )
  }
  for (const roles of profiles) {
    assert(
      !canComplete(step, roles),
      `${path}: ${roles.join(", ")} can complete the personal task with no assignment`,
    )
  }
  console.log(
    `${path}: personal completion checked. Test getAssignee separately with distinct people.`,
  )
}

const args = process.argv.slice(2)
const personal = new Set(args.slice(1))
if (
  args.length &&
  (args[0] !== "--personal" ||
    !personal.size ||
    !args.slice(1).every((p) => p.startsWith("/")))
) {
  throw new Error(
    "Use check-app.ts alone or add --personal '/exact/step/path' [more paths...]",
  )
}
const invited = org.node
  .findAll()
  .filter(isInvitation)
  .map((invite) => invite.roles.map((r) => `/${r.node.path}`))
for (const roles of invited) console.log("Invited roles:", roles.join(", "))

// Check the stock Todo as an unrelated control. Broad edits to the starter's
// Administrator grant can look correct when only the new task is tested.
for (const p of org.processes()) {
  for (const { path, form } of p.forms()) {
    if (!form.props.role) continue
    const step = {
      path: `/${path}`,
      owner: `/${form.props.role.node.path}`,
      start: p.startNodes().includes(form),
    }
    if (
      p.node.path === "operations/todo" &&
      !personal.has(step.path) &&
      (!canComplete(step, [step.owner]) ||
        !canComplete(step, [admin]) ||
        !canComplete(step, [admin], "another"))
    ) {
      const message = `${step.path}: starter Todo access changed. Check the scope of the Administrator rule.`
      if (args.length) throw new Error(message)
      console.warn(message)
    }
    if (personal.delete(step.path)) {
      assert(
        !step.start && form.hasAssigneeFunction,
        `${step.path}: expected a directly assigned follow-up Form`,
      )
      checkPersonal(step, invited)
    } else if (form.hasAssigneeFunction && !step.start) {
      checkAssigned(step)
    }
  }
}
assert(
  !personal.size,
  `No assigned Form found for: ${[...personal].join(", ")}. Run without --personal to list paths.`,
)

for (const p of org.processes()) {
  for (const { path, form } of p.forms()) {
    const roles = [form.props.role, ...(form.supportingRoles ?? [])]
    console.log(
      `/${path} roles:`,
      roles.flatMap((r) => (r ? [`/${r.node.path}`] : [])).join(", "),
    )
    const linked = Array.from(form.lookupOverrides())
      .filter(([, binding]) => binding.dependencies?.length)
      .map(([key]) => key)
    if (linked.length) {
      console.log(
        `/${path} linked: ${linked.join(", ")}. Test a stale pair and reopen a draft with a choice outside the first 20. See linked.ts.`,
      )
    }
    if (!form.browser)
      console.warn(
        `/${path}: no browser schema export. Verify custom rendering.`,
      )
    else await checkExport(`/${path}`, form.browser.exportName, true, linked)
  }
}

// A smoke test of ordinary role-based starter policies. This models a provider
// user with one active role. Delegations and contextual grants need their own tests.
function permitted(
  listPath: string,
  roles: string[],
  as: string,
  action: string,
) {
  const principal = { type: "PF::ProviderUser", id: "example" }
  const resource = { type: "PF::List", id: listPath }
  const role = (id: string) => ({ type: "PF::Role", id })
  const result = isAuthorized({
    principal,
    resource,
    action: { type: "PF::Action", id: action },
    context: {},
    policies: { staticPolicies },
    entities: [
      {
        uid: principal,
        attrs: { roles: [{ __entity: role(as) }] },
        parents: [role(as)],
      },
      {
        uid: resource,
        attrs: { roles: roles.map((id) => ({ __entity: role(id) })) },
        parents: [],
      },
      ...roles.map((id) => ({ uid: role(id), attrs: {}, parents: [] })),
    ],
  })
  return allowed(result)
}
for (const list of org.lists()) {
  const path = list.normalizedPath()
  if (list.hasForm) {
    assert(
      list.outputFieldNames().includes("id"),
      `${path}: include a stable id in output`,
    )
    assert(list.browser, `${path}: provide detail browser metadata`)
    await checkExport(`${path}/edit`, list.browser.exportName, list.hasUpdate)
  }
  if (list.hasUpdate) {
    // Dashboard saves select every output column, even the hidden ID.
    const missing = list
      .outputFieldNames()
      .filter((key) => !list.formFieldNames().includes(key))
    assert(
      !missing.length,
      `${path}: update response lacks ${missing.join(", ")}. Add to the detail struct and return these values from itemQuery and update.`,
    )
  }
  if (list.startProcess) {
    const start = org.formByPath(list.startProcess.startStepPath)
    if (start) {
      const starters = [start.props.role, ...(start.supportingRoles ?? [])]
      if (!list.roles.some((viewer) => starters.includes(viewer))) {
        console.warn(
          `${path}: no individual List role can start ${list.startProcess.path}. Check supportingRoles on the first Form or explicitly test the intended role combination.`,
        )
      }
    }
  }
  if (list.hasCreate) {
    assert(list.createBrowser, `${path}: provide creation browser metadata`)
    await checkExport(`${path}/create`, list.createBrowser.exportName)
    const roles = list.roles.map((r) => `/${r.node.path}`)
    const writers = roles.filter(
      (r) =>
        permitted(path, roles, r, "view") &&
        permitted(path, roles, r, "create"),
    )
    assert(
      writers.length,
      `${path}: no single List role can view and create; check custom.cedar`,
    )
    if (permitted(path, roles, "/Unrelated", "create")) {
      console.warn(
        `${path}: even an unrelated role can create. Check the resource and role scope.`,
      )
    }
    console.log(`${path} can create: ${writers.join(", ")}`)
  }
  if (list.hasUpdate) {
    const roles = list.roles.map((r) => `/${r.node.path}`)
    assert(
      roles.some(
        (r) =>
          permitted(path, roles, r, "view") &&
          permitted(path, roles, r, "update"),
      ),
      `${path}: no single role can both view and update. Check permissions.`,
    )
  }
  console.log(
    `${path} starts ${list.startProcess?.path ?? "no primary process"}`,
  )
}
// The starter's db/ rule also matches src/db/. Detect source files that
// would vanish from a fresh checkout. Skip non-repositories and disposable
// copies that sit entirely inside an ignored directory of some other repo.
if (spawnSync("git", ["check-ignore", "-q", "--", "."]).status === 1) {
  const ignored = spawnSync(
    "git",
    [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "-z",
      "--",
      "src",
      "test",
      "tests",
      "scripts",
      "cedar",
      "drizzle",
    ],
    { encoding: "utf8" },
  )
  assert.equal(ignored.status, 0, ignored.stderr)
  const lost = ignored.stdout
    .split("\0")
    .filter((f) => /\.(?:[cm]?[jt]sx?|cedar|sql)$/.test(f))
  assert(
    !lost.length,
    `Git ignores source files: ${lost.join(", ")}. Keep code in src/store/ and generated data in db/.`,
  )
}

console.log(
  `Checked ${org.processes().length} processes, ${org.lists().length} Lists and browser exports.`,
)
