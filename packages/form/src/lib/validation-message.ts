import type { Translate } from "@pf/shadcn-components"

export function validationMessage(message: string, t: Translate): string {
  if (message.startsWith('Expected "'))
    return t("Expected {{choices}}", {
      choices: message.slice("Expected ".length),
    })
  const version = /^Expected a UUID v(\d+)$/.exec(message)?.[1]
  if (version) return t("Expected a UUID v{{version}}", { version })
  const pattern = /^Expected a string matching the RegExp (.+)$/s.exec(
    message,
  )?.[1]
  if (pattern)
    return t("Expected a string matching the RegExp {{pattern}}", { pattern })
  const comparison = /^Expected a value (.+) (\S+)$/.exec(message)
  const limit = comparison?.[2]
  if (limit) {
    switch (comparison?.[1]) {
      case "that is a multiple of":
        return t("Expected a value that is a multiple of {{limit}}", { limit })
      case "greater than":
        return t("Expected a value greater than {{limit}}", { limit })
      case "greater than or equal to":
        return t("Expected a value greater than or equal to {{limit}}", {
          limit,
        })
      case "less than":
        return t("Expected a value less than {{limit}}", { limit })
      case "less than or equal to":
        return t("Expected a value less than or equal to {{limit}}", { limit })
      case "with a length of at least":
        return t("Expected a value with a length of at least {{limit}}", {
          limit,
        })
      case "with a length of at most":
        return t("Expected a value with a length of at most {{limit}}", {
          limit,
        })
    }
  }
  const range = /^Expected a value between (\S+) and (\S+)$/.exec(message)
  if (range?.[1] && range[2])
    return t("Expected a value between {{min}} and {{max}}", {
      min: range[1],
      max: range[2],
    })
  switch (message) {
    case "Expected a string with no leading or trailing whitespace":
      return t("Expected a string with no leading or trailing whitespace")
    case "Expected array":
      return t("Expected array")
    case "Expected a UUID":
      return t("Expected a UUID")
    case "Expected an integer":
      return t("Expected an integer")
    case "Expected number":
      return t("Expected number")
    case "Expected string":
      return t("Expected string")
    case "Expected boolean":
      return t("Expected boolean")
    case "Missing key":
      return t("Missing key")
    case "Required":
      return t("Required")
    case "Field cannot be required while hidden":
      return t("Field cannot be required while hidden")
    case "This field is required":
      return t("This field is required")
    case "must be a valid email address":
      return t("must be a valid email address")
    case "must be a valid phone number (7-15 digits)":
      return t("must be a valid phone number (7-15 digits)")
    case "Must be a numeric string":
      return t("Must be a numeric string")
    case "Must be a valid HTTPS URL (e.g. https://example.com/path)":
      return t("Must be a valid HTTPS URL (e.g. https://example.com/path)")
    case "Choose a date and enter a time.":
      return t("Choose a date and enter a time.")
    case "External participant email is required":
      return t("External participant email is required")
    case "External participant email must be a valid email address":
      return t("External participant email must be a valid email address")
    case "Select an option from the suggestions.":
      return t("Select an option from the suggestions.")
    default:
      return message
  }
}
