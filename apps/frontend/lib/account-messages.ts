import { ClientError } from "graphql-request"
import type { TFunction } from "i18next"

// Query errors can be presented again on every render.
const reportedTypeErrors = new WeakSet<TypeError>()

export function accountError(t: TFunction, error: unknown, fallback: string) {
  if (error instanceof ClientError) {
    const first = error.response.errors?.[0]
    switch (first?.extensions?.["code"]) {
      case "NotAuthorized":
        return t("Not authorised")
      case "UNAUTHENTICATED":
        return t("Your session is unavailable or has expired. Log in again.")
      case "DATABASE_ERROR":
      case "INTERNAL_ERROR":
        return fallback
    }
    if (first?.message) return accountMessage(t, first.message)
    return fallback
  }
  // Fetch rejects with TypeError, but its wording varies by browser and locale.
  if (error instanceof TypeError) {
    if (!reportedTypeErrors.has(error)) {
      reportedTypeErrors.add(error)
      console.error("Dashboard account operation failed", error)
    }
    return fallback
  }
  return error instanceof Error ? accountMessage(t, error.message) : fallback
}

// These APIs return English messages rather than error codes. Only translate
// known platform responses; leave diagnostics and organisation data intact.
export function accountMessage(t: TFunction, message: string) {
  // Keep these prefixes in sync with packages/graphql-api/src/lib/system-resolvers.ts.
  const pending = "A pending invitation already exists for: "
  const invalid = "Invalid role IDs: "
  if (message.startsWith(pending))
    return t("A pending invitation already exists for: {{email}}", {
      email: message.slice(pending.length),
    })
  if (message.startsWith(invalid))
    return t("Invalid role IDs: {{ids}}", {
      ids: message.slice(invalid.length),
    })
  switch (message) {
    case "WebAuthn is not supported in this browser":
      return t("WebAuthn is not supported in this browser")
    case "An active token already uses this name. Choose another name.":
      return t("An active token already uses this name. Choose another name.")
    case "Connecting apps is temporarily unavailable. Try again shortly.":
      return t("Connecting apps is temporarily unavailable. Try again shortly.")
    case "Enter a name and select 1, 7, or 14 days for a new secret.":
      return t("Enter a name and select 1, 7, or 14 days for a new secret.")
    case "Enter a name and select 1, 7, or 14 days.":
      return t("Enter a name and select 1, 7, or 14 days.")
    case "Sign in with your own account to connect this app.":
      return t("Sign in with your own account to connect this app.")
    case "This operation is no longer permitted. Reload the token list to see available actions.":
      return t(
        "This operation is no longer permitted. Reload the token list to see available actions.",
      )
    case "This token changed elsewhere. Reload the token list before trying again.":
      return t(
        "This token changed elsewhere. Reload the token list before trying again.",
      )
    case "This token is no longer available. Reload the token list.":
      return t("This token is no longer available. Reload the token list.")
    case "Token creation was not permitted. Ask your administrator to check your access.":
      return t(
        "Token creation was not permitted. Ask your administrator to check your access.",
      )
    case "Token replacement is not permitted by your organisation. Ask your administrator to check your access.":
      return t(
        "Token replacement is not permitted by your organisation. Ask your administrator to check your access.",
      )
    case "Unable to create the secret. Check your token list before retrying.":
      return t(
        "Unable to create the secret. Check your token list before retrying.",
      )
    case "Unable to load delegated access.":
      return t("Unable to load delegated access.")
    case "Unable to update the token. Reload the token list before retrying.":
      return t(
        "Unable to update the token. Reload the token list before retrying.",
      )
    case "You are not permitted to inspect this owner's Delegation Tokens.":
      return t(
        "You are not permitted to inspect this owner's Delegation Tokens.",
      )
    case "You can only connect an app for your own account.":
      return t("You can only connect an app for your own account.")
    case "Your organisation has not granted your account permission to connect apps. Ask your administrator to check your access.":
      return t(
        "Your organisation has not granted your account permission to connect apps. Ask your administrator to check your access.",
      )
    case "Your session is unavailable or has expired. Log in again.":
      return t("Your session is unavailable or has expired. Log in again.")
    case "Your sign-in method cannot verify token creation. Ask your administrator for a supported sign-in method or token issuance permission.":
      return t(
        "Your sign-in method cannot verify token creation. Ask your administrator for a supported sign-in method or token issuance permission.",
      )
    case "Your sign-in method cannot verify token replacement. Ask your administrator for a supported sign-in method or token issuance permission.":
      return t(
        "Your sign-in method cannot verify token replacement. Ask your administrator for a supported sign-in method or token issuance permission.",
      )
    case "Add a replacement Passkey before removing this one.":
      return t("Add a replacement Passkey before removing this one.")
    case "Enter a name for this Passkey.":
      return t("Enter a name for this Passkey.")
    case "Passkey management is not available for this account in this organisation.":
      return t(
        "Passkey management is not available for this account in this organisation.",
      )
    case "Passkey registration could not be verified. You can try again.":
      return t("Passkey registration could not be verified. You can try again.")
    case "This Passkey is already registered. Try a different authenticator.":
      return t(
        "This Passkey is already registered. Try a different authenticator.",
      )
    case "Unable to add this Passkey.":
      return t("Unable to add this Passkey.")
    case "Unable to load Passkeys.":
      return t("Unable to load Passkeys.")
    case "Unable to remove this Passkey.":
      return t("Unable to remove this Passkey.")
    case "Unable to rename this Passkey.":
      return t("Unable to rename this Passkey.")
    case "Unable to start Passkey registration.":
      return t("Unable to start Passkey registration.")
    case "This request was already completed. Reload your token list; its secret cannot be shown again.":
      return t(
        "This request was already completed. Reload your token list; its secret cannot be shown again.",
      )
    case "Not authorised":
      return t("Not authorised")
    case "FRONTEND_JWT_TOKEN is not configured":
      return t("FRONTEND_JWT_TOKEN is not configured")
    case "cedarPolicies query returned no data":
      return t("cedarPolicies query returned no data")
    case "Enter a valid email address":
      return t("Enter a valid email address")
    case "Select at least one role":
      return t("Select at least one role")
    case "Invitation not found":
      return t("Invitation not found")
    case "A user with this email already exists. Manage that user's roles instead of creating an invitation.":
      return t(
        "A user with this email already exists. Manage that user's roles instead of creating an invitation.",
      )
    case "There is no live registration link to revoke.":
      return t("There is no live registration link to revoke.")
    case "Not authorized to issue Registration Links":
      return t("Not authorized to issue Registration Links")
    case "Could not create Invitation. Check for an existing pending Invitation before retrying; if none exists, contact your administrator.":
      return t(
        "Could not create Invitation. Check for an existing pending Invitation before retrying; if none exists, contact your administrator.",
      )
    case "This invitation can no longer be changed. Create a new invitation if you need to grant roles again.":
      return t(
        "This invitation can no longer be changed. Create a new invitation if you need to grant roles again.",
      )
    case "Assign at least one role before generating a registration link.":
      return t(
        "Assign at least one role before generating a registration link.",
      )
    case "Registration links are unavailable while the passkey provider is disabled.":
      return t(
        "Registration links are unavailable while the passkey provider is disabled.",
      )
    case "An active registration link already exists. Reveal or rotate it instead.":
      return t(
        "An active registration link already exists. Reveal or rotate it instead.",
      )
    case "There is no active registration link.":
      return t("There is no active registration link.")
    case "Could not update the registration link. Refresh and try again.":
      return t("Could not update the registration link. Refresh and try again.")
    case "Trusted frontend origin is not configured.":
      return t("Trusted frontend origin is not configured.")
    case "Registration link encryption is not configured correctly.":
      return t("Registration link encryption is not configured correctly.")
    case "Registration link could not be processed. Refresh and try again.":
      return t(
        "Registration link could not be processed. Refresh and try again.",
      )
    case "Provider user not found":
      return t("Provider user not found")
    case "Names for this user are managed by the external identity provider.":
      return t(
        "Names for this user are managed by the external identity provider.",
      )
    case "First and last names must each be at most 128 characters.":
      return t("First and last names must each be at most 128 characters.")
    case "Failed to fetch updated provider user":
      return t("Failed to fetch updated provider user")
    case "Failed to update user. Please try again.":
      return t("Failed to update user. Please try again.")
    case "Failed to update notification preferences":
      return t("Failed to update notification preferences")
    case "Settings request unavailable":
      return t("Settings request unavailable")
    case "This organisation has too many roles to load in the invitation form. Please contact support.":
      return t(
        "This organisation has too many roles to load in the invitation form. Please contact support.",
      )
    default:
      return message
  }
}
