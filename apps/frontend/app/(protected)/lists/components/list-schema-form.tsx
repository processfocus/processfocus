"use client"

import type { ComponentProps } from "react"
import { EffectSchemaForm } from "@pf/form/effect-schema-form"
import { BrowserFormDefinition } from "@/components/browser-form-definition"

type Props = Omit<ComponentProps<typeof EffectSchemaForm>, "schema"> & {
  formPath: string
}

export function ListSchemaForm({ formPath, ...props }: Props) {
  return (
    <BrowserFormDefinition stepPath={formPath} loading={<p>Loading form…</p>}>
      {(schema) => (
        <EffectSchemaForm
          {...props}
          schema={schema}
          stepPath={formPath.slice(0, formPath.lastIndexOf("/"))}
        />
      )}
    </BrowserFormDefinition>
  )
}
