import assert from "node:assert/strict"
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Result, Schema } from "effect"
import { isForm, isOrganisation } from "../packages/process/src/lib/brands"
import { readFormMaskingPolicy } from "../packages/process/src/lib/form-masking-policy"
import { parseOrganisationDeployManifest } from "../packages/process/src/lib/organisation-deploy-manifest"
import { cleanupTempPath } from "./test-temp.mjs"

const fixture = resolve("fixtures/external-authoring")
const pfcli = resolve("cli/pfcli/src/main.ts")
const directory = await mkdtemp(join(tmpdir(), "processfocus-authoring-"))
try {
  await cp(fixture, directory, { recursive: true })

  const packageVersion = async (packageRoot: string): Promise<string> => {
    const manifest = JSON.parse(
      await readFile(resolve(packageRoot, "package.json"), "utf8"),
    ) as { version: string }
    return manifest.version
  }
  const sdkVersion = await packageVersion("packages/sdk")
  const runtimeVersion = await packageVersion("packages/runtime")
  const awsLambdaVersion = await packageVersion("plugins/aws")
  const posthogVersion = await packageVersion("plugins/posthog")
  const tarballs = {
    processfocus: resolve(
      `dist/packages/processfocus/processfocus-${sdkVersion}.tgz`,
    ),
    runtime: resolve(
      `dist/packages/processfocus-runtime/processfocus-runtime-${runtimeVersion}.tgz`,
    ),
    awsLambda: resolve(
      `dist/packages/processfocus-plugin-aws-lambda/processfocus-plugin-aws-lambda-${awsLambdaVersion}.tgz`,
    ),
    posthog: resolve(
      `dist/packages/processfocus-plugin-posthog/processfocus-plugin-posthog-${posthogVersion}.tgz`,
    ),
  }
  const packageJsonPath = join(directory, "package.json")
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as {
    dependencies: Record<string, string>
    overrides?: Record<string, string>
  }
  packageJson.dependencies["processfocus"] = tarballs.processfocus
  packageJson.dependencies["@processfocus/runtime"] = tarballs.runtime
  packageJson.dependencies["@processfocus/plugin-aws-lambda"] =
    tarballs.awsLambda
  packageJson.dependencies["@processfocus/plugin-posthog"] = tarballs.posthog
  packageJson.overrides = {
    processfocus: tarballs.processfocus,
    "@processfocus/runtime": tarballs.runtime,
    "@processfocus/plugin-aws-lambda": tarballs.awsLambda,
    "@processfocus/plugin-posthog": tarballs.posthog,
  }
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`)

  const tsconfigPath = join(directory, "tsconfig.json")
  const tsconfig = JSON.parse(await readFile(tsconfigPath, "utf8")) as {
    references?: unknown
  }
  delete tsconfig.references
  await writeFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`)

  const run = (command: string[]) => {
    const result = Bun.spawnSync(command, {
      cwd: directory,
      stdout: "inherit",
      stderr: "inherit",
    })
    if (result.exitCode !== 0) throw new Error(`${command.join(" ")} failed`)
  }

  run([
    "bun",
    "install",
    "--ignore-scripts",
    `--config=${resolve(import.meta.dir, "../bunfig.toml")}`,
  ])
  await cp(
    join(directory, "node_modules/processfocus"),
    join(directory, "node_modules/processfocus-copy"),
    { recursive: true },
  )
  run(["bun", "run", "typecheck"])
  run(["bun", "run", "build"])
  run(["bun", "run", "validate"])
  run(["bun", "run", "cross-copy"])
  run(["bun", pfcli, "build", ".", "--output", "pfcli-dist"])

  run(["bun", "src/exercise-artifact.mjs", "pfcli-dist"])

  // The server schema is interpreted by the host, not the consumer's Effect copy.
  const artifact: unknown = await import(
    pathToFileURL(join(directory, "pfcli-dist/org.js")).href
  )
  if (
    typeof artifact !== "object" ||
    artifact === null ||
    !("org" in artifact) ||
    !isOrganisation(artifact.org)
  )
    throw new Error("Missing packaged organisation")
  const form = artifact.org.node
    .findAll()
    .find((node) => node.node.path === "Operations/Plugin/Submit")
  if (!isForm(form)) throw new Error("Missing packaged plugin form")
  const serverCodec = Schema.make(form.submissionEffectSchema.ast)
  const decoded = Schema.decodeUnknownSync(serverCodec)({
    summary: "  Packaged plugin  ",
  })
  if (
    JSON.stringify(decoded) !== JSON.stringify({ summary: "Packaged plugin" })
  )
    throw new Error("Host failed to decode the packaged server schema")
  if (
    !Result.isFailure(Schema.decodeUnknownResult(serverCodec)({ summary: "x" }))
  )
    throw new Error("Host accepted invalid packaged plugin input")

  const readPolicy = async (output: string) => {
    const file = join(directory, output, "deploy-manifest.json")
    const manifest = parseOrganisationDeployManifest(
      JSON.parse(await readFile(file, "utf8")),
    )
    return readFormMaskingPolicy(manifest)
  }
  assert.equal(await readPolicy("pfcli-dist"), undefined)

  const buildSchool = async (
    policyName: "maskingPolicy" | "redactedPolicy",
  ) => {
    await writeFile(
      join(directory, "src/index.ts"),
      `import { school, ${policyName} } from "./masked-school.js"\nexport const org = school(${policyName})\n`,
    )
    run(["bun", pfcli, "build", ".", "--output", "school-dist"])
    const school = await readPolicy("school-dist")
    assert.equal(school?.coverage, "forms-and-custom-tables")
    return school
  }
  const school = await buildSchool("maskingPolicy")
  assert.deepEqual(
    school.rules.map((rule) => [rule.path, rule.sensitivity, rule.strategy]),
    [
      [["studentNumber"], "Personal", "PseudonymousIdentifier"],
      [["yearLevel"], "Internal", "Keep"],
      [["learningNeeds"], "Sensitive", "Redact"],
    ],
  )
  const studentRule = school.rules[0]
  assert.ok(studentRule?.strategy === "PseudonymousIdentifier")
  assert.deepEqual(studentRule.classification, {
    id: "school.student-number",
    extends: "PersonalIdentifier",
    sensitivity: "Personal",
  })
  assert.equal(studentRule.domain, "school.student-number")
  assert.equal(studentRule.prefix, "STU-")
  assert.equal(studentRule.length, 8)

  const changed = await buildSchool("redactedPolicy")
  assert.deepEqual(changed.migrations, school.migrations)
  assert.deepEqual(changed.tables, school.tables)
  assert.deepEqual(changed.rules, [
    {
      path: studentRule.path,
      stepPath: studentRule.stepPath,
      source: "form",
      processPath: studentRule.processPath,
      classification: studentRule.classification,
      sensitivity: studentRule.sensitivity,
      nullable: false,
      valueType: "String",
      strategy: "Redact",
    },
    ...school.rules.slice(1),
  ])

  await writeFile(
    join(directory, "src/index.ts"),
    'export { org } from "./masked-orders.js"\n',
  )
  run(["bun", pfcli, "build", ".", "--output", "masked-dist"])
  const policy = await readPolicy("masked-dist")
  assert.equal(policy?.coverage, "forms-and-custom-tables")
  assert.ok(policy.migrations.organisation)
  const student = policy.tables.find((t) => t.table === "student")
  assert.ok(student?.rows === "masked")
  assert.deepEqual(
    student.columns.map((c) => [c.name, c.classification]),
    [
      ["id", "RecordId"],
      ["given", "FirstName"],
      ["surname", "LastName"],
      ["email", "Email"],
    ],
  )
  const orders = policy.tables.find((t) => t.table === "sales_order")
  assert.ok(orders?.rows === "masked")
  assert.deepEqual(
    orders.columns.map((c) => [c.name, c.type, c.nullable, c.strategy]),
    [
      ["id", "integer", false, "PseudonymousIdentifier"],
      ["dispatch_destination", "text(255)", true, "SyntheticEmail"],
      ["created_by", "text", false, "PseudonymousIdentifier"],
      ["created_at", "real", false, "Redact"],
      ["updated_at", "integer", true, "Redact"],
      ["_deleted", "integer", false, "Keep"],
    ],
  )
  assert.deepEqual(
    policy.tables.find((t) => t.table === "outbox"),
    { table: "outbox", rows: "none" },
  )
  for (const rule of policy.rules) {
    assert.equal(rule.processPath, "/Sales/Orders")
    assert.equal(rule.stepPath, "/Sales/Orders/Capture")
  }
  assert.deepEqual(
    policy.rules.map(({ path, classification, sensitivity, strategy }) => [
      path,
      classification,
      sensitivity,
      strategy,
    ]),
    [
      [
        ["orderNumber"],
        "BusinessReference",
        "Internal",
        "PseudonymousIdentifier",
      ],
      [["customerName"], "PersonName", "Personal", "SyntheticName"],
      [["customerEmail"], "Email", "Personal", "SyntheticEmail"],
      [["deliveryInstructions"], "FreeText", "Confidential", "Redact"],
      [["team", "mailbox"], "Email", "Internal", "SyntheticEmail"],
    ],
  )
  // An independent write is not covered by the classified customerEmail Form field.
  const migrationFile = join(
    directory,
    "drizzle/20261201000000_orders/migration.sql",
  )
  const schema = await readFile(migrationFile, "utf8")
  for (const [change, diagnostic] of [
    [
      "ALTER TABLE sales_order RENAME COLUMN dispatch_destination TO recipient;",
      "Physical schema mismatch at sales_order.dispatch_destination",
    ],
    [
      "CREATE TABLE independent_copy (customerEmail TEXT); INSERT INTO independent_copy VALUES ('private@example.org');",
      "Missing classification for table independent_copy",
    ],
  ] as const) {
    await writeFile(
      migrationFile,
      `${schema}\n--> statement-breakpoint\n${change}`,
    )
    const failed = Bun.spawnSync(
      ["bun", pfcli, "build", ".", "--output", "invalid-dist"],
      { cwd: directory },
    )
    const output = `${failed.stdout}${failed.stderr}`
    assert.notEqual(failed.exitCode, 0)
    assert.ok(output.includes(diagnostic), output)
    assert.ok(!output.includes("private@example.org"))
  }
} finally {
  await cleanupTempPath(directory)
}
