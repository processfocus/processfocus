import { Schema } from "effect"
import {
  BooleanField,
  CheckboxGroupField,
  type CheckboxGroupOption,
  TextBlock,
  TextField,
  Wrapper,
} from "@pf/form-schema"
import { getPlatformTranslator } from "@/lib/platform-translations"

export const providerUserForm = (
  roles: readonly CheckboxGroupOption[],
  provider: string,
  taskAssignmentEmailAvailable: boolean,
  t = getPlatformTranslator({}),
) =>
  Schema.Struct({
    identity: Wrapper(
      {
        explanation: TextBlock(
          provider === "passkey"
            ? t(
                "First and last names can be edited here. Email remains read-only; full name is computed from the saved names.",
              )
            : t(
                "Email and name come from the external identity provider and are read-only here.",
              ),
        ),
        email: TextField({ label: t("Email"), readOnly: true }),
        firstName:
          provider === "passkey"
            ? Schema.optional(TextField({ label: t("First Name") }))
            : TextField({ label: t("First Name"), readOnly: true }),
        lastName:
          provider === "passkey"
            ? Schema.optional(TextField({ label: t("Last Name") }))
            : TextField({ label: t("Last Name"), readOnly: true }),
        fullName: TextField({
          label: t("Full Name (auto-computed)"),
          readOnly: true,
        }),
      },
      { label: t("User Information") },
    ),
    assignments: Wrapper(
      {
        roleIds: CheckboxGroupField({ label: t("Roles"), options: roles }),
      },
      { label: t("Role Assignments") },
    ),
    notifications: Wrapper(
      {
        taskAssignmentEmail: BooleanField({
          label: t("Task Assignment Emails"),
          description: taskAssignmentEmailAvailable
            ? t("Send email notifications when new tasks are assigned")
            : t("Email delivery is not configured."),
          readOnly: !taskAssignmentEmailAvailable,
          default: false,
        }),
        executionFailureEmail: BooleanField({
          label: t("Execution failures"),
          description: t(
            "Send email notifications for fatal execution failures",
          ),
          default: false,
        }),
      },
      { label: t("Notification Preferences") },
    ),
  })
