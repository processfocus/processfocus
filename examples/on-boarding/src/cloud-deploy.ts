import { CloudDeploy } from "@processfocus/cloud-deploy"

// PR jobs build this checkout without credentials to resolve private branches.
const ciRevision =
  process.env["GITHUB_ACTIONS"] === "true"
    ? process.env["GITHUB_SHA"]
    : undefined

export const cloudDeploy = new CloudDeploy({
  platformRef: ciRevision ?? "trunk",
})
