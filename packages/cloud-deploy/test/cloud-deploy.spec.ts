import { CloudDeploy, readCloudDeploy } from "../src/index"
import { expect, it } from "bun:test"

it.each([
  { platformRef: "trunk" },
  { platformRef: "a".repeat(40), platformSource: "public" as const },
])("reads a CloudDeploy export: %o", (props) => {
  expect(readCloudDeploy({ cloudDeploy: new CloudDeploy(props) })).toEqual(
    props,
  )
})

it.each([
  { cloudDeploy: { platformRef: "" } },
  { cloudDeploy: { platformRef: " \t " } },
  { cloudDeploy: { platformRef: "trunk", platformSource: "external" } },
  {},
])("rejects an invalid CloudDeploy module: %o", (module) => {
  expect(() => readCloudDeploy(module)).toThrow()
})
