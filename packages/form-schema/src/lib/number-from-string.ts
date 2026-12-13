import {
  Effect,
  Number as EffectNumber,
  Option,
  Schema,
  SchemaGetter,
  SchemaIssue,
} from "effect"
import { FormPlatformMessage } from "./form-annotations"

/** Preserve the authored numeric-string contract, including explicit non-finite values. */
export const NumberFromString = Schema.String.pipe(
  Schema.decodeTo(Schema.Number, {
    decode: SchemaGetter.transformEffect((value) => {
      const parsed = EffectNumber.parse(value)
      return Option.isSome(parsed)
        ? Effect.succeed(parsed.value)
        : Effect.fail(
            new SchemaIssue.InvalidValue(
              {
                [FormPlatformMessage]: true,
                message: "Must be a numeric string",
              },
              value,
            ),
          )
    }),
    encode: SchemaGetter.transform(String),
  }),
)
