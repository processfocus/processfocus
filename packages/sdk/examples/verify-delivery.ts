import {
  prepareExecutableSubmission,
  validateOrganisation,
} from "processfocus/testing"
import { deliveryForm } from "./delivery-form.js"
import { org } from "./delivery-process.js"

const flowErrors = validateOrganisation(org)
if (flowErrors.length > 0) throw new Error(flowErrors.join("\n"))

const pickup = prepareExecutableSubmission(
  deliveryForm,
  { method: "pickup", address: "Old address from a draft" },
  {},
)
if (pickup.errors.length > 0 || Object.hasOwn(pickup.values, "address")) {
  throw new Error("Pickup should ignore a draft delivery address")
}

const missingAddress = prepareExecutableSubmission(
  deliveryForm,
  { method: "delivery" },
  {},
)
if (!missingAddress.errors.some(({ field }) => field === "address")) {
  throw new Error("Delivery should require an address")
}

const address = "10 Main Street"
const delivery = prepareExecutableSubmission(
  deliveryForm,
  { method: "delivery", address },
  {},
)
if (delivery.errors.length > 0 || delivery.values["address"] !== address) {
  throw new Error("Delivery should keep a submitted address")
}
