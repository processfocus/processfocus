import { Schema } from "effect"

export const CloudDeploySchema = Schema.Struct({
  platformRef: Schema.optional(Schema.Trim.check(Schema.isMinLength(1))),
  platformSource: Schema.optional(Schema.Literals(["private", "public"])),
})

export type CloudDeployProps = typeof CloudDeploySchema.Type

export class CloudDeploy {
  readonly platformRef?: string | undefined
  readonly platformSource?: CloudDeployProps["platformSource"]

  constructor(props: CloudDeployProps) {
    this.platformRef = props.platformRef
    this.platformSource = props.platformSource
  }
}

const CloudDeployModule = Schema.Struct({ cloudDeploy: CloudDeploySchema })

/** Read the named export structurally so separate package copies work. */
export const readCloudDeploy = (module: unknown): CloudDeployProps =>
  Schema.decodeUnknownSync(CloudDeployModule)(module).cloudDeploy
