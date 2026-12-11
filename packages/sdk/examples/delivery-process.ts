import { Form, OrgUnit, Organisation, Process, Role } from "processfocus"
import { deliveryForm } from "./delivery-form.js"

export const org = new Organisation({ name: "Example Shop" })
const fulfilment = new OrgUnit(org, "Fulfilment", { name: "Fulfilment" })
const requester = new Role(fulfilment, "Requester", { name: "Requester" })

const delivery = new Process(fulfilment, "Delivery", {
  name: "Delivery request",
  purpose: "Record whether an order will be picked up or delivered",
})
const request = new Form(delivery, "Request", {
  name: "Request delivery",
  form: deliveryForm,
  // Copy delivery-form.ts into src/ when using this step in your organisation.
  browser: { entrypoint: "src/delivery-form.ts", exportName: "deliveryForm" },
  role: requester,
})
delivery.start(request).end()
