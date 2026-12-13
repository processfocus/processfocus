import { CloudAssembly } from "aws-cdk-lib/cx-api"
import { registerCdkTestCleanup } from "./test-temp.mjs"
import { afterAll } from "bun:test"

registerCdkTestCleanup(CloudAssembly, afterAll)
