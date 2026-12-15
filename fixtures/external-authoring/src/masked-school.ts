import {
  Form,
  OrgUnit,
  Organisation,
  PoliciesConfig,
  Process,
  Role,
} from "processfocus"
import { Mask, defineMaskingPolicy, mask } from "processfocus/classification"
import {
  excluded,
  orderClassification,
  studentClassification,
} from "./order-tables.js"
import { SchoolDataClass, enrolmentForm } from "./school-form.js"

export const maskingPolicy = defineMaskingPolicy([
  mask(
    SchoolDataClass.StudentNumber,
    Mask.identifier({
      domain: "school.student-number",
      prefix: "STU-",
      length: 8,
    }),
  ),
  mask(SchoolDataClass.YearLevel, Mask.keep()),
  mask(SchoolDataClass.LearningNeeds, Mask.redact()),
])

export const redactedPolicy = defineMaskingPolicy([
  mask(SchoolDataClass.StudentNumber, Mask.redact()),
  ...maskingPolicy.slice(1),
])

export const school = (policy: typeof maskingPolicy): Organisation => {
  const org = new Organisation({
    name: "School",
    maskingPolicy: policy,
    tableClassifications: [
      studentClassification,
      orderClassification,
      excluded,
    ],
  })
  new PoliciesConfig(org, "Policies", { policyFiles: ["cedar/example.cedar"] })
  const office = new OrgUnit(org, "Office", { name: "Office" })
  const enrol = new Process(office, "Enrol", {
    name: "Enrol",
    purpose: "Enrol a student",
  })
  enrol
    .start(
      new Form(enrol, "Capture", {
        role: new Role(office, "Staff"),
        form: enrolmentForm,
        browser: {
          entrypoint: "src/school-form.ts",
          exportName: "enrolmentForm",
        },
      }),
    )
    .end()
  return org
}
