import {
  Form,
  OrgUnit,
  Organisation,
  PoliciesConfig,
  Process,
  Role,
} from "processfocus"
import { wrappedOrderForm } from "./order-form.js"
import {
  excluded,
  orderClassification,
  studentClassification,
} from "./order-tables.js"

export const org = new Organisation({
  name: "Shop",
  requireDataClassification: true,
  tableClassifications: [studentClassification, orderClassification, excluded],
})
new PoliciesConfig(org, "Policies", { policyFiles: ["cedar/example.cedar"] })
const sales = new OrgUnit(org, "Sales", { name: "Sales" })
const orders = new Process(sales, "Orders", {
  name: "Orders",
  purpose: "Capture orders",
})
orders
  .start(
    new Form(orders, "Capture", {
      role: new Role(sales, "Staff"),
      form: wrappedOrderForm,
      browser: {
        entrypoint: "src/order-form.ts",
        exportName: "wrappedOrderForm",
      },
    }),
  )
  .end()
