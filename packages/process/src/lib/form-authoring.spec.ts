import {
  DateTime,
  Effect,
  Layer,
  Effect as MigratedEffect,
  Schema,
  SchemaAST,
  SchemaGetter,
} from "effect"
import {
  BooleanField,
  CalendarSlotField,
  CurrentProviderUser,
  DateField,
  FormDefault,
  FormDescription,
  FormLabel,
  FormReadOnly,
  LinkButton,
  ListField,
  LookupField,
  NumberFieldFrom,
  NumberFromString,
  ProviderUserField,
  TEXTBLOCK_CONTENT_SYMBOL,
  TableField,
  TextArea,
  TextBlock,
  TextField,
  TextFieldFrom,
  Wrapper,
  fieldAnnotation,
} from "@pf/form-schema"
import { Form, mergeFormDefaults, resolveFormFieldDefaults } from "../index"
import { buildFlowContext } from "./flow-context"
import { FormDecorationError } from "./form-decoration"
import { Organisation } from "./organisation"
import { Process } from "./process"
import { Role } from "./role"
import { describe, expect, it } from "bun:test"

const context = buildFlowContext(
  "execution",
  DateTime.makeUnsafe("2026-09-16"),
  [],
)
const initial = { ...context, step: {} }
const completed = { ...context, step: { first: context.process.startStep } }
const emptyServices = Layer.empty as Layer.Layer<unknown>
const setup = () => {
  const org = new Organisation({ name: "Lazy forms" })
  const role = new Role(org, "role", { name: "Role" })
  const process = new Process(org, "process", {
    name: "Process",
    purpose: "Test",
  })
  const first = new Form(process, "first", {
    role,
    form: () => ({ name: TextField(), rows: ListField({ name: TextField() }) }),
  })
  return { org, role, process, flow: process.start(first) }
}

const evidenceTable = () => TableField({ name: TextField({ label: "Name" }) })

describe("constructor Form authoring", () => {
  it("infers decoded static-schema submissions and downstream state without display fields", async () => {
    const { role, process } = setup()
    const form = new Form(process, "static", {
      role,
      form: Schema.Struct({
        section: Wrapper({
          count: NumberFieldFrom(NumberFromString),
          display: TextField({ readOnly: true }),
        }),
        nested: Schema.Struct({
          name: TextField(),
          display: TextField({ readOnly: true }),
        }),
        help: TextBlock("Enter a count"),
      }),
      onSubmit: (input) => {
        const count: number = input.count
        const name: string = input.nested.name
        // @ts-expect-error encoded strings are decoded before callbacks
        const encoded: string = input.count
        // @ts-expect-error wrappers flatten into the submission
        input.section
        // @ts-expect-error read-only fields are absent from submissions
        input.display
        // @ts-expect-error nested read-only fields are absent from submissions
        input.nested.display
        // @ts-expect-error structural fields are absent from submissions
        input.help
        void encoded
        return Effect.sync(() =>
          expect({ count, name }).toEqual({ count: 12, name: "A" }),
        )
      },
    })
    const flow = process.start(form)
    const next = new Form(flow, "after-static", {
      role,
      form: Schema.Struct({ summary: TextField() }),
      bindings: (state) => {
        const count: number = state.count
        const name: string = state.nested.name
        // @ts-expect-error encoded strings never enter downstream state
        const encoded: string = state.count
        // @ts-expect-error read-only fields never enter downstream state
        state.nested.display
        void encoded
        return { summary: { default: `${name}: ${count}` } }
      },
    })
    flow.next(next).end()
    await Effect.runPromise(
      form
        .executeSubmit({ count: 12, nested: { name: "A" } })
        .pipe(Effect.provide(emptyServices)),
    )
    expect(
      await Effect.runPromise(
        next.resolveDefaults(
          { count: 12, nested: { name: "A" } },
          {
            process: completed.process,
            step: { static: completed.step.first },
          },
        ),
      ),
    ).toEqual({ summary: "A: 12" })
  })

  it("keeps static projection inert and resolves content/defaults with request-local state", async () => {
    const { role, flow } = setup()
    let calls = 0
    const fallback = TextBlock("Open a todo")
    const form = new Form(flow, "next", {
      role,
      form: ({ content }) => ({
        link: content((state, ctx) => {
          calls++
          return LinkButton(`mailto:${state.name}`, ctx.process.executionId)
        }, fallback),
        name: TextField().check(Schema.isMinLength(1)),
        evidence: evidenceTable(),
        display: TextArea({ readOnly: true }),

        confirmed: BooleanField({ required: true }),
      }),
      bindings: (state) => ({
        name: { default: state.name.toUpperCase() },
        evidence: { default: state.rows },
        display: { default: state.name },
      }),
    })
    const decode = Schema.decodeUnknownSync(
      Schema.make<Schema.Codec<unknown>>(form.submissionEffectSchema.ast),
    )
    const staticFields = form.output
    expect(calls).toBe(0)
    expect(
      fieldAnnotation(staticFields.link.ast, TEXTBLOCK_CONTENT_SYMBOL),
    ).toBe("Open a todo")
    const input = {
      name: "Pat",
      confirmed: true,
      display: "ignored",
      evidence: [],
    }
    expect(decode(input)).toEqual({ name: "Pat", confirmed: true })
    const first = { name: "one@example.com", rows: [{ name: "one" }] }
    const second = { name: "two@example.com", rows: [{ name: "two" }] }
    expect(
      await Effect.runPromise(form.resolveDefaults(first, completed)),
    ).toMatchObject({
      name: "ONE@EXAMPLE.COM",
      display: first.name,
      evidence: first.rows,
    })
    expect(
      await Effect.runPromise(form.resolveDefaults(second, completed)),
    ).toMatchObject({
      name: "TWO@EXAMPLE.COM",
      display: second.name,
      evidence: second.rows,
    })
    const presentation = form.resolvePresentation(first, completed)
    expect(presentation["link"]).toMatchObject({
      href: "mailto:one@example.com",
    })
    expect(presentation["link"]?.label).toBeUndefined()
    expect(decode(input)).toEqual({ name: "Pat", confirmed: true })
    expect(
      fieldAnnotation(form.output.link.ast, TEXTBLOCK_CONTENT_SYMBOL),
    ).toBe("Open a todo")
  })

  it("preserves wrappers, nested optional transformations, list defaults and shared table helpers", async () => {
    const { role, flow } = setup()
    const form = new Form(flow, "nested", {
      role,
      form: Schema.Struct({
        wrapper: Wrapper({ flat: TextField(), reviewer: ProviderUserField() }),
        nested: Schema.optional(Schema.Struct({ name: TextField() })),
        rows: ListField({ name: TextField() }),
        count: NumberFieldFrom(NumberFromString).pipe(
          Schema.withDecodingDefaultType(MigratedEffect.sync(() => 5)),
        ),
        annotated: Schema.optional(Schema.String),
        owner: ProviderUserField(),
      }),
      bindings: (state) => ({
        wrapper: {
          fields: {
            flat: { default: state.name },
            reviewer: { default: CurrentProviderUser } as const,
          },
        },
        nested: {
          fields: { name: { default: state.name, description: state.name } },
        },
        rows: { default: state.rows, fields: { name: { label: state.name } } },
        count: { default: state.name },
        annotated: {
          default: state.name,
          label: state.name,
          autoComplete: "name",
        },
        owner: { default: CurrentProviderUser } as const,
      }),
    })
    const state = { name: "12", rows: [{ name: "row" }] }
    const fields = form.getFieldsWithState(state, completed)
    expect(form.resolvePresentation(state, completed)).toMatchObject({
      "nested.name": { description: "12" },
      "rows.name": { label: "12" },
      annotated: { autoComplete: "name", label: "12" },
    })
    expect(
      Schema.decodeUnknownSync(Schema.Struct(fields))({
        wrapper: { flat: "x", reviewer: "pu-one" },
        rows: [],
        owner: "pu-one",
      }),
    ).toMatchObject({ count: 5 })
    expect(
      Schema.decodeUnknownSync(Schema.Struct(fields))({
        wrapper: { flat: "x", reviewer: "pu-one" },
        rows: [],
        count: "12",
        owner: "pu-one",
      }),
    ).toMatchObject({ count: 12 })
    expect(
      await Effect.runPromise(
        form.resolveDefaults(state, completed, undefined, "pu-one"),
      ),
    ).toMatchObject({
      reviewer: "pu-one",
      flat: "12",
      nested: { name: "12" },
      rows: state.rows,
      count: "12",
      annotated: "12",
    })
  })

  it("binds transformed struct children by their encoded type", async () => {
    const { role, flow } = setup()
    const form = new Form(flow, "encoded", {
      role,
      form: Schema.Struct({
        group: Schema.Struct({ count: Schema.Number }).pipe(
          Schema.encodeTo(Schema.Struct({ count: NumberFromString })),
        ),
      }),
      bindings: (state) => ({
        group: { fields: { count: { default: state.name } } },
      }),
    })
    const state = { name: "12", rows: [] }
    const defaults = await Effect.runPromise(
      form.resolveDefaults(state, completed),
    )
    expect(defaults).toEqual({ group: { count: "12" } })
    expect(
      Schema.decodeUnknownSync(
        Schema.Struct(form.getFieldsWithState(state, completed)),
      )(defaults),
    ).toEqual({ group: { count: 12 } })
  })

  it("applies child bindings over container defaults and supplies new list rows per request", async () => {
    const { role, flow } = setup()
    const schema = Schema.Struct({
      group: Schema.Struct({
        name: TextField(),
        note: TextField(),
        rows: ListField({ name: TextField(), note: TextField() }),
      }).annotate({
        [FormDefault]: {
          name: "schema",
          note: "keep",
          rows: [
            { name: "old", note: "first" },
            { name: "other", note: "second" },
          ],
        },
      }),
      rows: ListField({
        name: Schema.optional(TextField({ default: "fallback" })),
        accepted: Schema.optional(BooleanField({ default: true })),
        count: Schema.optional(Schema.Number.annotate({ [FormDefault]: 5 })),
      }),
    })
    const form = new Form(flow, "containers", {
      role,
      form: schema,
      bindings: (state) => ({
        group: {
          fields: {
            name: { default: state.name || undefined },
            rows: { fields: { name: { default: state.name || undefined } } },
          },
        },
        rows: {
          default: [
            {},
            { name: "explicit" },
            { name: "", accepted: false, count: 0 },
          ],
          fields: { name: { default: state.name || undefined } },
        },
      }),
    })
    for (const name of ["Alice", "", "Bob"]) {
      const state = { name, rows: [] }
      expect(
        await Effect.runPromise(form.resolveDefaults(state, completed)),
      ).toEqual({
        group: {
          name: name || "schema",
          note: "keep",
          rows: [
            { name: name || "old", note: "first" },
            { name: name || "other", note: "second" },
          ],
        },
        rows: [
          { name: name || "fallback", accepted: true, count: 5 },
          { name: "explicit", accepted: true, count: 5 },
          { name: "", accepted: false, count: 0 },
        ],
      })
      expect(
        form.resolvePresentation(state, completed)["rows"]?.rowDefaults,
      ).toEqual({ name: name || "fallback", accepted: true, count: 5 })
    }
  })

  it("overrides authored defaults only for requests with defined values", async () => {
    const { role, flow } = setup()
    const form = new Form(flow, "fallback", {
      role,
      form: Schema.Struct({
        name: TextField({ default: "fallback" }),
        accepted: BooleanField({ default: true, required: true }),
        count: Schema.Number.annotateKey({ [FormDefault]: 5 }),
      }),
      bindings: (state) =>
        state.name === "omit"
          ? {}
          : {
              name: {
                default: state.name === "unset" ? undefined : state.name,
              },
              accepted: state.name === "unset" ? undefined : { default: false },
              count: { default: state.name === "unset" ? undefined : 0 },
            },
    })
    for (const name of ["omit", "", "unset", "again", "omit"]) {
      const defaults = await Effect.runPromise(
        form.resolveDefaults({ name, rows: [] }, completed),
      )
      expect(defaults).toEqual(
        name === "omit" || name === "unset"
          ? { name: "fallback", accepted: true, count: 5 }
          : { name, accepted: false, count: 0 },
      )
    }
  })

  it("keeps optional encoded defaults isolated between requests", async () => {
    const { role, flow } = setup()
    const form = new Form(flow, "optional-request-default", {
      role,
      form: Schema.Struct({
        count: NumberFieldFrom(NumberFromString).pipe(
          Schema.withDecodingDefaultType(MigratedEffect.sync(() => 5)),
        ),
      }),
      bindings: (state) => ({ count: { default: state.name || undefined } }),
    })
    for (const name of ["12", "7", "", "12"]) {
      const fields = form.getFieldsWithState({ name, rows: [] }, completed)
      const defaults = await Effect.runPromise(resolveFormFieldDefaults(fields))
      expect(defaults).toEqual(name ? { count: name } : {})
      const schema = Schema.Struct(fields)
      expect(Schema.decodeUnknownSync(schema)({})).toEqual({ count: 5 })
      expect(Schema.decodeUnknownSync(schema)(defaults)).toEqual({
        count: name ? Number(name) : 5,
      })
      expect(
        Schema.decodeUnknownSync(schema)(
          mergeFormDefaults(defaults, { count: "9" }),
        ),
      ).toEqual({ count: 9 })
    }
  })

  it("preserves wrapper submission fields when resolving request bindings", async () => {
    const { role, flow } = setup()
    const form = new Form(flow, "bound-wrapper", {
      role,
      form: Schema.Struct({
        group: Wrapper({ name: TextField({ default: "fresh" }) }),
      }),
      bindings: (state) => ({ group: { label: state.name } }),
    })
    for (const name of ["First", "Second"]) {
      expect(
        await Effect.runPromise(
          form.resolveOriginalValues({ name }, completed),
        ),
      ).toEqual({ name })
      expect(
        await Effect.runPromise(form.resolveOriginalValues({}, completed)),
      ).toEqual({ name: "fresh" })
      expect(
        form.resolvePresentation({ name, rows: [] }, completed),
      ).toMatchObject({ group: { label: name } })
    }
  })

  it("separates encoded business defaults from placeholders and encodes stored originals once", async () => {
    const { role, flow } = setup()
    const schema = Schema.Struct({
      name: TextFieldFrom(
        Schema.String.pipe(
          Schema.decodeTo(Schema.String, {
            decode: SchemaGetter.transform((value) => `${value}!`),
            encode: SchemaGetter.transform((value) => value.slice(0, -1)),
          }),
        ),
        { default: "fresh" },
      ),
      count: Schema.optional(NumberFieldFrom(NumberFromString)),
      date: Schema.optional(DateField()),
    })
    const form = new Form(flow, "originals", { role, form: schema })
    const defaults = await Effect.runPromise(
      form.resolveOriginalValues({}, completed),
    )
    expect(defaults).toEqual({ name: "fresh" })
    expect(Schema.decodeUnknownSync(schema)(defaults).name).toBe("fresh!")
    const stored = {
      name: "saved!",
      count: 12,
      date: "2026-10-20T00:00:00.000Z",
    }
    const originals = await Effect.runPromise(
      form.resolveOriginalValues(stored, completed),
    )
    expect(originals).toEqual({ name: "saved", count: "12", date: stored.date })
    const decoded = Schema.decodeUnknownSync(schema)(originals)
    expect(decoded.name).toBe(stored.name)
    expect(decoded.count).toBe(stored.count)
    expect(decoded.date && DateTime.formatIso(decoded.date)).toBe(stored.date)
    expect(
      await Effect.runPromise(form.resolveOriginalValues({}, completed)),
    ).toEqual(defaults)
  })

  it("infers optional submitted containers and exposes only editable rule values", async () => {
    const { role, flow } = setup()
    const children = {
      edit: TextField(),
      display: TextField({ readOnly: true }),
      help: TextBlock("Help"),
    }
    const form = new Form(flow, "optional-rules", {
      role,
      form: () => ({
        leaf: Schema.optional(TextField({ readOnly: true })),
        nested: Schema.optional(Schema.Struct(children)),
        list: Schema.optional(ListField(children)),
      }),
    })
    const next = flow.next(form)
    const after = new Form(next, "after", {
      role,
      form: Schema.Struct({ summary: TextField() }),
      bindings: (state) => {
        const edit: string | undefined = state.nested?.edit
        const row: string | undefined = state.list?.[0]?.edit
        // @ts-expect-error read-only values are absent from process state
        state.leaf
        // @ts-expect-error nested display values are absent from process state
        state.nested?.display
        // @ts-expect-error list display values are absent from process state
        state.list?.[0]?.display
        return { summary: { default: edit ?? row ?? "" } }
      },
    })
    next.next(after).end()
    expect(
      Schema.decodeUnknownSync(
        Schema.make<Schema.Codec<unknown>>(form.submissionEffectSchema.ast),
      )({ leaf: "ignored" }),
    ).toEqual({})
    expect(form.output).toHaveProperty("nested")
  })

  it("infers the actual forEach item, completed steps, rule targets and aggregated output", async () => {
    const { role, flow } = setup()
    const perItem = new Form(flow, "review", {
      role,
      forEach: { items: (state) => Effect.succeed(state.rows) },
      form: Schema.Struct({
        answer: TextField(),
        display: TextField({ readOnly: true }),
      }),
      bindings: (_state, ctx, item) => ({
        answer: {
          default: `${ctx.step.first.providerUser.email}:${item.name}`,
        },
        display: { default: item.name },
      }),
    })
    const after = new Form(flow.next(perItem), "after", {
      role,
      form: Schema.Struct({ accepted: BooleanField() }),
      bindings: (state) => {
        const answers: readonly { readonly answer: string }[] = state.review
        // @ts-expect-error read-only fields never enter the aggregated output
        answers[0]?.display
        return { accepted: { default: answers.length > 0 } }
      },
    })
    expect(after.isForm).toBe(true)
    expect(perItem.hasForEach).toBe(true)
    for (const name of ["one", "two"])
      expect(
        await Effect.runPromise(
          perItem.resolveDefaults({ name: "start", rows: [] }, completed, {
            name,
          }),
        ),
      ).toMatchObject({
        display: name,
        answer: `${completed.step.first.providerUser.email}:${name}`,
      })
  })

  it("resolves optionalWith text metadata on both sides without changing intrinsic defaults", async () => {
    const { role, flow } = setup()
    let calls = 0
    const form = new Form(flow, "optional-text", {
      role,
      form: Schema.Struct({
        name: TextField({ default: "Static name", label: "Static name" }).pipe(
          Schema.withDecodingDefaultType(
            MigratedEffect.sync(() => "intrinsic"),
          ),
        ),
        nested: Schema.Struct({
          name: TextField({
            default: "Static name",
            label: "Static name",
          }).pipe(
            Schema.withDecodingDefaultType(
              MigratedEffect.sync(() => "nested intrinsic"),
            ),
          ),
        }),
      }),
      bindings: (state) => {
        calls++
        const name = { default: state.name, label: state.name }
        return { name, nested: { fields: { name } } }
      },
    })
    expect(calls).toBe(0)
    expect(fieldAnnotation(form.output.name.ast, FormLabel)).toBe("Static name")
    const state = { name: "Resolved name", rows: [] }
    const fields = form.getFieldsWithState(state, completed)
    expect(calls).toBe(1)
    const schema = Schema.Struct(fields)
    expect(Schema.decodeUnknownSync(schema)({ nested: {} })).toEqual({
      name: "intrinsic",
      nested: { name: "nested intrinsic" },
    })
    expect(
      Schema.decodeUnknownSync(schema)({
        name: undefined,
        nested: { name: undefined },
      }),
    ).toEqual({
      name: "intrinsic",
      nested: { name: "nested intrinsic" },
    })
    const edited = { name: "Edited", nested: { name: "Nested edit" } }
    expect(Schema.decodeUnknownSync(schema)(edited)).toEqual(edited)
    expect(Schema.encodeSync(schema)(edited)).toEqual(edited)
    expect(
      await Effect.runPromise(form.resolveDefaults(state, completed)),
    ).toEqual({
      name: "Resolved name",
      nested: { name: "Resolved name" },
    })
    expect(form.resolvePresentation(state, completed)).toMatchObject({
      name: { label: "Resolved name" },
      "nested.name": { label: "Resolved name" },
    })
    expect(fieldAnnotation(form.output.name.ast, FormLabel)).toBe("Static name")
  })

  it("preserves transformed nested Struct fields for typed rules and field reuse", async () => {
    const { role, flow } = setup()
    const form = new Form(flow, "nested-rules", {
      role,
      form: Schema.Struct({
        staticNested: Schema.Struct({
          name: TextField().pipe(
            Schema.withDecodingDefaultType(
              MigratedEffect.sync(() => "static intrinsic"),
            ),
          ),
        }),
        dynamicNested: Schema.Struct({
          name: TextField().pipe(
            Schema.withDecodingDefaultType(
              MigratedEffect.sync(() => "dynamic intrinsic"),
            ),
          ),
          count: NumberFromString.pipe(
            Schema.withDecodingDefaultType(MigratedEffect.sync(() => 5)),
          ),
          renamed: TextField().pipe(
            Schema.withDecodingDefaultType(
              MigratedEffect.sync(() => "renamed intrinsic"),
            ),
          ),
        }).pipe(
          Schema.encodeKeys({ renamed: "wire_name" }),
          Schema.encodeTo(
            Schema.Struct({
              name: Schema.optional(Schema.String),
              count: Schema.optional(Schema.String),
              wire_name: Schema.optional(TextField()),
            }),
          ),
        ),
      }),
      bindings: (state) => ({
        dynamicNested: {
          fields: {
            name: { default: state.name },
            wire_name: { label: state.name, default: state.name },
          },
        },
      }),
    })
    expect(
      Schema.decodeUnknownSync(Schema.Struct(form.output.staticNested.fields))(
        {},
      ),
    ).toEqual({ name: "static intrinsic" })
    const fields = form.getFieldsWithState(
      { name: "Resolved", rows: [] },
      completed,
    )
    expect(
      await Effect.runPromise(
        form.resolveDefaults({ name: "Resolved", rows: [] }, completed),
      ),
    ).toMatchObject({ dynamicNested: { wire_name: "Resolved" } })
    const reused = fields.dynamicNested
    expect(Schema.decodeUnknownSync(reused)({})).toEqual({
      name: "dynamic intrinsic",
      count: 5,
      renamed: "renamed intrinsic",
    })
    expect(
      Schema.decodeUnknownSync(reused)({
        name: "Edited",
        count: "12",
        wire_name: "Renamed",
      }),
    ).toEqual({ name: "Edited", count: 12, renamed: "Renamed" })
    expect(
      Schema.encodeSync(reused)({
        name: "Edited",
        count: 12,
        renamed: "Renamed",
      }),
    ).toEqual({ name: "Edited", count: "12", wire_name: "Renamed" })

    const encoded = SchemaAST.toEncoded(reused.ast)
    if (!SchemaAST.isObjects(encoded))
      throw new Error("Expected encoded struct")
    const wireName = encoded.propertySignatures.find(
      (property) => property.name === "wire_name",
    )!
    expect(fieldAnnotation(wireName.type, FormLabel)).toBe("Resolved")
  })

  it("does not discover query factories during metadata resolution and retains override precedence", async () => {
    const { role, flow } = setup()
    let bindings = 0
    const form = new Form(flow, "queries", {
      role,
      form: ({ query }) => ({
        parent: TextField(),
        bound: LookupField({}),
        choice: LookupField({
          query: query((state) => {
            bindings++
            return (filter, limit) =>
              Effect.succeed([
                { value: state.name, label: `${filter}:${limit}` },
              ])
          }),
        }),
        slot: CalendarSlotField({
          timeZone: "UTC",
          query: query(
            (state) => () =>
              Effect.succeed([
                {
                  value: state.name,
                  startsAt: "2026-09-16T00:00:00Z",
                  endsAt: "2026-09-16T01:00:00Z",
                },
              ]),
          ),
        }),
      }),
      bindings: (state) => ({
        bound: {
          query: () =>
            Effect.succeed([
              { value: "id", label: "Display", searchText: state.name },
            ]),
        },
      }),
    })
    const one = { name: "one", rows: [] }
    form.resolvePresentation(one, completed)
    await Effect.runPromise(form.resolveDefaults(one, completed))
    expect(bindings).toBe(0)
    expect(
      await Effect.runPromise(
        form
          .executeLookupWithState("bound", "", 10, one, completed)
          .pipe(Effect.provide(emptyServices)),
      ),
    ).toEqual([{ value: "id", label: "Display", searchText: "one" }])
    const lookup = form.executeLookupWithState(
      "choice",
      "search",
      10,
      one,
      completed,
    )
    const calendar = form.executeCalendarSlotsWithState(
      "slot",
      { name: "two", rows: [] },
      completed,
    )
    // Query services are intentionally absent; these fixture queries are pure.
    expect(
      await Effect.runPromise(Effect.provide(lookup, emptyServices)),
    ).toEqual([{ value: "one", label: "search:10" }])
    expect(
      await Effect.runPromise(Effect.provide(calendar, emptyServices)),
    ).toMatchObject([{ value: "two" }])
    form.lookups.choice
      .dependsOn([form.lookups.parent])
      .setQuery((input) =>
        Effect.succeed([{ value: input.parent, label: input.parent }]),
      )
    expect(
      await Effect.runPromise(
        Effect.provide(
          form.executeLookupWithState(
            "choice",
            "",
            10,
            one,
            completed,
            undefined,
            { parent: "override" },
          ),
          emptyServices,
        ),
      ),
    ).toEqual([{ value: "override", label: "override" }])
    expect(bindings).toBe(1)
  })

  it("binds optional lookups and validates untyped query results", async () => {
    const { role, process } = setup()
    const form = new Form(process, "optional-query", {
      role,
      form: ({ query }) => ({
        choice: Schema.optional(
          LookupField({
            query: query(
              () => () =>
                Effect.succeed([{ value: "actual", label: "Actual" }]),
            ),
          }),
        ),
      }),
    })
    expect(
      await Effect.runPromise(
        form
          .executeLookupWithState("choice", "", 10, {}, initial)
          .pipe(Effect.provide(emptyServices)),
      ),
    ).toEqual([{ value: "actual", label: "Actual" }])

    const bad = new Form(process, "invalid-query", {
      role,
      form: ({ query }) => ({
        choice: LookupField({
          // @ts-expect-error exercise runtime validation for untyped callers
          query: query(
            () => () => Effect.succeed([{ value: 1, label: "Wrong" }]),
          ),
        }),
      }),
    })
    await expect(
      Effect.runPromise(
        bad
          .executeLookupWithState("choice", "", 10, {}, initial)
          .pipe(Effect.provide(emptyServices)),
      ),
    ).rejects.toThrow()
  })

  it("rejects untyped value-bearing content", () => {
    const { role, process } = setup()
    const form = new Form(process, "bad", {
      role,
      form: ({ content }) => ({
        // @ts-expect-error exercise the runtime guard for untyped callers too
        bad: content(() => TextField({ readOnly: true })),
      }),
    })
    expect(() => form.getFieldsWithState({}, initial)).toThrow(
      FormDecorationError,
    )
  })

  it("preserves transformed struct and wrapper container annotations", async () => {
    const { role, process } = setup()
    const fields = {
      nested: Schema.Struct({
        name: TextField().pipe(
          Schema.withDecodingDefaultType(MigratedEffect.sync(() => "Nested")),
        ),
      }).annotate({
        [FormLabel]: "Nested label",
        [FormDescription]: "Nested description",
      }),
      wrapper: Wrapper({
        flat: TextField(),
      }).annotate({
        [FormLabel]: "Wrapper label",
        [FormDescription]: "Wrapper description",
      }),
    }
    const inline = new Form(process, "annotated-inline", {
      role,
      form: () => fields,
    })
    expect(inline.resolvePresentation({}, initial)).toMatchObject({
      nested: {
        label: "Nested label",
        description: "Nested description",
      },
      wrapper: {
        label: "Wrapper label",
        description: "Wrapper description",
      },
    })
  })

  it("rejects untyped defaults and deferred schema annotations without publishing them", () => {
    const { role, process } = setup()
    const form = new Form(process, "bad-default", {
      role,
      form: Schema.Struct({ name: TextField() }),
      // @ts-expect-error also exercise the untyped runtime result guard
      bindings: () => ({ name: { default: 42 } }),
    })
    expect(() => form.getFieldsWithState({}, initial)).toThrow(
      FormDecorationError,
    )
    const unknown = new Form(process, "unknown", {
      role,
      form: Schema.Struct({ section: Wrapper({ name: TextField() }) }),
      bindings: () => ({
        section: {
          fields: { name: { label: "Name" }, missing: { default: "oops" } },
        },
      }),
    })
    expect(() => unknown.getFieldsWithState({}, initial)).toThrow(
      "form.section.missing",
    )
    expect(
      () =>
        new Form(process, "bad-classification", {
          role,
          form: ({ query }) => ({
            name: TextField().annotate({
              [FormReadOnly]: query(() => true),
            }),
          }),
        }),
    ).toThrow("deferred value is not allowed")
  })
})

// Constructor contextual typing is the public proof surface, not manually typed helpers.
const rejectedTypes = () => {
  const { role, flow } = setup()
  new Form(flow, "types", {
    role,
    // @ts-expect-error inline value helper is retired
    form: ({ value: _value, content, query }) => ({
      // @ts-expect-error readOnly classification is static
      classification: TextField({ readOnly: query(() => true) }),
      // @ts-expect-error requiredness is static
      required: BooleanField({ required: query(() => true) }),

      // @ts-expect-error value-bearing fields cannot be structural content
      content: content(() => TextField({ readOnly: true })),
      transformed: NumberFieldFrom(NumberFromString),

      // @ts-expect-error query results preserve the lookup contract
      lookup: LookupField({ query: query(() => () => Effect.succeed([1])) }),
      name: TextField(),
    }),
    bindings: (state) => {
      // @ts-expect-error process state is inferred
      state.unknown
      return { name: { default: state.name } }
    },
  })
  new Form(flow, "wrong-target", {
    role,
    form: Schema.Struct({ name: TextField() }),
    // @ts-expect-error no such field
    bindings: () => ({ missing: { default: "x" } }),
  })
  new Form(flow, "wrong-row-encoded", {
    role,
    form: Schema.Struct({
      rows: ListField({ count: NumberFieldFrom(NumberFromString) }),
    }),
    // @ts-expect-error list row defaults also require the encoded string
    bindings: () => ({ rows: { fields: { count: { default: 12 } } } }),
  })
  new Form(flow, "wrong-encoded", {
    role,
    form: Schema.Struct({
      section: Wrapper({
        count: Schema.optional(NumberFieldFrom(NumberFromString)),
      }),
    }),
    // @ts-expect-error transformed inputs require encoded strings
    bindings: () => ({ section: { fields: { count: { default: 12 } } } }),
  })
}
void rejectedTypes

const rejectedDeclarations = (condition: boolean) => {
  const { role, flow } = setup()
  new Form(flow, "conditional", {
    role,
    // @ts-expect-error value-bearing definitions must have definite keys
    form: () => (condition ? { name: TextField() } : { other: TextField() }),
  })
  const optional: { name?: ReturnType<typeof TextField> } = {}
  new Form(flow, "optional", {
    role,
    // @ts-expect-error optional values use Schema.optional, not optional definitions
    form: () => optional,
  })
}
void rejectedDeclarations
