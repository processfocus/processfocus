import { Form, type OrgUnit, Process, type Role } from "@pf/process"
import { processStartDemoForm } from "../forms/process-start-demo-form"

export function registerStartRequestDemo(
  operations: OrgUnit,
  employee: Role,
): void {
  const processStartDemo = new Process(operations, "start-request-demo", {
    name: "Start Request Demo",
    purpose: "Demonstrate conditional questions on a Process start form",
  })
  processStartDemo
    .start(
      new Form(processStartDemo, "Request", {
        form: processStartDemoForm,
        browser: {
          entrypoint: "src/forms/process-start-demo-form.ts",
          exportName: "processStartDemoForm",
        },
        role: employee,
      }),
    )
    .end()
}
