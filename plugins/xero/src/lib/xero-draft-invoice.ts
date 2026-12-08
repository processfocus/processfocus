import { Context, type Effect, Schema } from "effect"
import type { XeroInvoiceError } from "./errors"
import {
  CalendarDate,
  EmailAddress,
  XeroContactId,
  XeroInvoiceId,
  XeroInvoiceNumber,
} from "./identities"

const cents = Schema.Number.pipe(
  Schema.check(Schema.makeFilter(Number.isSafeInteger)),
)
const nonBlank = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1)))
const Tracking = Schema.Array(
  Schema.Struct({
    category: nonBlank,
    option: nonBlank,
  }),
).pipe(
  Schema.check(Schema.isMinLength(1)),
  Schema.check(
    Schema.makeFilter(
      (tracking) =>
        new Set(tracking.map((entry) => entry.category.toLowerCase())).size ===
        tracking.length,
    ),
  ),
)

export const DraftSalesInvoice = Schema.Struct({
  contactId: XeroContactId,
  reference: nonBlank,
  // Stable duplicate-check/idempotency scope when the display adds a suffix.
  duplicateReference: Schema.optional(nonBlank),
  ignoreVoidedOrDeletedInvoices: Schema.optional(Schema.Boolean),
  type: Schema.Literal("ACCREC"),
  status: Schema.Literal("DRAFT"),
  date: CalendarDate,
  dueDate: CalendarDate,
  currency: Schema.Literal("NZD"),
  lineAmountType: Schema.Literal("Inclusive"),
  lines: Schema.Array(
    Schema.Struct({
      itemCode: nonBlank,
      description: nonBlank,
      quantity: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
      unitAmountCents: cents,
      lineAmountCents: cents,
      taxCents: cents,
      // Keep expected amounts for reconciliation, but let Xero price this line.
      useItemPrice: Schema.optional(Schema.Literal(true)),
      taxType: nonBlank,
      // Xero resolves these category and option names to its tenant-owned IDs.
      // Keeping names in the authoring contract avoids leaking a tenant's IDs.
      tracking: Schema.optional(Tracking),
    }),
  ).pipe(Schema.check(Schema.isMinLength(1))),
  totalCents: cents.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  taxCents: cents,
  subtotalCents: cents,
  // Older saved previews did not capture recipient intent. They remain readable,
  // but a new write requires this field and rechecks the live contact.
  expectedRecipientEmails: Schema.optional(
    Schema.Array(
      Schema.Trim.pipe(
        Schema.check(Schema.makeFilter(Schema.is(EmailAddress))),
      ),
    ).pipe(Schema.check(Schema.isMinLength(1))),
  ),
}).pipe(
  Schema.check(
    Schema.makeFilter(
      (invoice) =>
        invoice.dueDate >= invoice.date &&
        (invoice.duplicateReference === undefined ||
          matchesInvoiceReference(
            invoice.reference,
            invoice.duplicateReference,
          )) &&
        invoice.lines.every(
          (line) =>
            line.quantity * line.unitAmountCents === line.lineAmountCents,
        ) &&
        invoice.lines.reduce((sum, line) => sum + line.lineAmountCents, 0) ===
          invoice.totalCents &&
        invoice.lines.reduce((sum, line) => sum + line.taxCents, 0) ===
          invoice.taxCents &&
        invoice.totalCents - invoice.taxCents === invoice.subtotalCents,
    ),
  ),
)
export type DraftSalesInvoice = typeof DraftSalesInvoice.Type

export const DraftInvoiceResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("created-draft"),
    invoiceId: XeroInvoiceId,
    invoiceNumber: XeroInvoiceNumber,
    status: Schema.Literal("DRAFT"),
  }),
  Schema.Struct({
    kind: Schema.Literal("skipped-existing"),
    existingInvoices: Schema.NonEmptyArray(
      Schema.Struct({
        invoiceId: XeroInvoiceId,
        invoiceNumber: XeroInvoiceNumber,
        status: Schema.String,
      }),
    ),
  }),
])
export type DraftInvoiceResult = typeof DraftInvoiceResult.Type

export const isVoidedOrDeletedInvoice = (status: string): boolean =>
  status === "VOIDED" || status === "DELETED"

export const matchesInvoiceReference = (
  actual: string,
  reference: string,
): boolean => {
  const normalize = (value: string) =>
    value.trim().replace(/\s+/g, " ").toUpperCase()
  const candidate = normalize(actual)
  const expected = normalize(reference)
  return candidate === expected || candidate.startsWith(`${expected} `)
}

/** Creates drafts only, for an already resolved contact; never updates contacts. */
export class XeroDraftInvoice extends Context.Service<
  XeroDraftInvoice,
  {
    readonly createIfAbsent: (
      invoice: DraftSalesInvoice,
    ) => Effect.Effect<DraftInvoiceResult, XeroInvoiceError>
  }
>()("@processfocus/plugin-xero/XeroDraftInvoice") {}
