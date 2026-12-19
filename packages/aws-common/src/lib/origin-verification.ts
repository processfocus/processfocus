import {
  GetParameterCommand,
  ParameterNotFound,
  SSMClient,
} from "@aws-sdk/client-ssm"
import * as Schema from "effect/Schema"

export const originVerifyHeader = "x-pf-origin-verify"
export const originVerifyKey = "origin-verify"
export const originVerifyParameterEnv = "PF_ORIGIN_VERIFY_PARAMETER"
export const originSecretCacheMs = 30_000

export function originVerifyParameter(prefix: string): string {
  return `${prefix}/${originVerifyKey}`
}

const secret = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))
const secrets = Schema.Struct({
  current: secret,
  previous: Schema.optionalKey(secret),
  activateAt: Schema.optionalKey(Schema.Number),
})
export type OriginSecrets = typeof secrets.Type
const decodeSecrets = Schema.decodeUnknownSync(Schema.fromJsonString(secrets))

export async function readOriginSecrets(
  name: string,
  ssm = new SSMClient(),
): Promise<OriginSecrets> {
  const { Parameter } = await ssm.send(
    new GetParameterCommand({ Name: name, WithDecryption: true }),
  )
  try {
    if (Parameter?.Type === "SecureString")
      return decodeSecrets(Parameter.Value)
  } catch {
    // Schema errors can include the parameter's value.
  }
  throw new Error("Invalid origin verification SecureString")
}

/** Before the first backend deployment, existing origins may be unguarded. */
export async function readOriginSecretsIfPresent(
  name: string,
): Promise<OriginSecrets | undefined> {
  const ssm = new SSMClient()
  try {
    return await readOriginSecrets(name, ssm)
  } catch (error) {
    if (!(error instanceof ParameterNotFound)) throw error
    return undefined
  } finally {
    ssm.destroy()
  }
}

export interface OriginSecretSource {
  readonly load: () => Promise<OriginSecrets>
  readonly current: () => string | undefined
}

export function originSecretForRequest(secrets: OriginSecrets): string {
  if (
    secrets.previous &&
    secrets.activateAt !== undefined &&
    Date.now() < secrets.activateAt
  )
    return secrets.previous
  return secrets.current
}

export function originSecretSource(name: string): OriginSecretSource {
  const ssm = new SSMClient()
  let cached:
    | { readonly value: OriginSecrets; readonly expires: number }
    | undefined
  let pending: Promise<OriginSecrets> | undefined
  return {
    current: () => cached && originSecretForRequest(cached.value),
    load: () => {
      if (cached && Date.now() < cached.expires)
        return Promise.resolve(cached.value)
      pending ??= readOriginSecrets(name, ssm)
        .then((value) => {
          cached = { value, expires: Date.now() + originSecretCacheMs }
          return value
        })
        .finally(() => {
          pending = undefined
        })
      return pending
    },
  }
}
