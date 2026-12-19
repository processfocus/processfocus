import { Effect } from "effect"
import {
  Form,
  NodeStep,
  OrgUnit,
  Organisation,
  Process,
  Role,
  buildOrganisationDeployManifest,
  readFormMaskingPolicy,
} from "@pf/process"
import { exportMasks } from "./execution-masking"
import { expect, it } from "bun:test"

it("exports empty state and completion identities only for declared processes and forms", () => {
  const org = new Organisation({
    name: "Shop",
    requireDataClassification: true,
  })
  const unit = new OrgUnit(org, "sales", { name: "Sales" })
  const role = new Role(unit, "staff")
  const review = new Process(unit, "review", {
    name: "Review",
    purpose: "Test",
  })
  new Form(review, "approve", { role, form: () => ({}) })
  const job = new Process(unit, "job", { name: "Job", purpose: "Test" })
  new NodeStep(job, "run", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const manifest = buildOrganisationDeployManifest({
    org,
    orgBundleSha256: "a".repeat(64),
    migrations: { system: "b".repeat(64), organisation: null },
  })
  const masks = exportMasks(readFormMaskingPolicy(manifest))
  const step = "/sales/review/approve"
  const person = {
    userId: "user",
    providerUserId: "provider",
    email: "staff@example.org",
    name: "Alice",
  }
  const state = JSON.stringify({ _completionIdentity: { [step]: person } })
  expect(masks.state("{}", "/sales/job", null)).toBe("{}")
  const masked = JSON.parse(masks.state(state, "/sales/review", null))
  expect(masked._completionIdentity[step]).toEqual({
    userId: masks.token("pf_user", person.userId),
    providerUserId: masks.token("pf_provider_user", person.providerUserId),
    email: masks.email(person.email),
    name: masks.name(person.name),
  })
  expect(() => masks.state("{}", "/sales/unknown", null)).toThrow(
    "Unmatched process",
  )
  expect(() => masks.state(state, "/sales/job", null)).toThrow(
    "Unknown completion step",
  )
  expect(() => masks.state('{"private":true}', "/sales/review", null)).toThrow(
    "Unknown state path",
  )
})
