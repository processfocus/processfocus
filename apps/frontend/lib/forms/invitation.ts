import { Schema } from "effect"
import {
  CheckboxGroupField,
  type CheckboxGroupOption,
  FormEmailInput,
  TextFieldFrom,
  Wrapper,
} from "@pf/form-schema"
import { getPlatformTranslator } from "@/lib/platform-translations"

export const invitationForm = (
  roles: readonly CheckboxGroupOption[],
  readOnly = false,
  t = getPlatformTranslator({}),
) =>
  Schema.Struct({
    invitation: Wrapper(
      {
        email: TextFieldFrom(
          Schema.Trim.check(
            Schema.makeFilter((value) =>
              !value
                ? t("Email is required")
                : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ||
                  t("Enter a valid email address"),
            ),
          ).annotate({ [FormEmailInput]: true }),
          { label: t("Email"), readOnly },
        ),
      },
      { label: t("Invitation") },
    ),
    assignments: Wrapper(
      {
        roleIds: CheckboxGroupField({
          label: t("Roles"),
          options: roles,
          readOnly,
        }).check(
          Schema.isMinLength(1, { message: t("Select at least one role") }),
        ),
      },
      { label: t("Role Assignments") },
    ),
  })
