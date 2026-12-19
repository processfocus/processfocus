import { createHmac, randomBytes } from "node:crypto"
import type { FormMaskingPolicy } from "@pf/process"

export class WriterEvidenceError extends Error {}

type Rule = FormMaskingPolicy["rules"][number]

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("Expected text")
  return value
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected object")
  return { ...value }
}

// This closure lives for one preparation only. Short author-defined identifiers
// can collide even when the underlying digest does not.
export const exportMasks = (policy: FormMaskingPolicy | undefined) => {
  const forms = new Map<string, Set<string>>()
  for (const { processPath, stepPath } of policy?.formSteps ?? []) {
    const paths = forms.get(processPath) ?? new Set<string>()
    paths.add(stepPath)
    forms.set(processPath, paths)
  }
  const key = randomBytes(32)
  const seen = new Map<string, string>()
  const token = (domain: string, value: string | number, length = 32) => {
    const digest = createHmac("sha256", key)
      .update(JSON.stringify([domain, value]))
      .digest("hex")
    if (length > digest.length) throw new Error("Unsupported identifier length")
    const result = digest.slice(0, length)
    const index = JSON.stringify([domain, result])
    if (seen.has(index) && seen.get(index) !== digest)
      throw new Error("Pseudonym collision")
    seen.set(index, digest)
    return result
  }
  const email = (value: string, domain = "platform.email") =>
    `${token(domain, value.trim().toLowerCase())}@example.invalid`
  const name = (value: string, domain = "platform.person-name") =>
    `Person ${token(domain, value)}`
  const identifier = (
    value: string | number,
    rule: { domain: string; prefix: string; length: number },
  ) => {
    const result =
      typeof value === "number"
        ? Number.parseInt(token(rule.domain, value, 13), 16)
        : rule.prefix + token(rule.domain, value, rule.length)
    if (result === value) throw new Error("Unchanged identifier")
    return result
  }
  const actor = (value: string): string => {
    if (value === "SYSTEM") return value
    // Retain the principal, never delegation, workload or request metadata.
    const prefix = /^pf:(delegation|workload|aws-role|trigger):/.exec(value)
    if (prefix) {
      const details = record(JSON.parse(value.slice(prefix[0].length)))
      if (prefix[1] === "trigger")
        return token("trigger", text(details["triggerId"]))
      value = text(
        prefix[1] === "delegation" ? details["ownerEmail"] : details["actor"],
      )
    }
    return value.includes("@") ? email(value) : token("pf_user", value)
  }

  const assertWriterEvidence = (
    owner: Rule,
    rules: readonly Rule[],
    value: unknown,
    evidence: unknown,
  ): void => {
    if (typeof evidence === "string") {
      if (evidence !== owner.stepPath) throw new WriterEvidenceError()
      return
    }
    if (evidence === undefined) {
      // A deferred patch can overwrite a Form answer. Never keep the raw
      // value without evidence in a Process that contains System Steps.
      const keepsFormValue =
        policy?.systemProcesses.includes(owner.processPath) &&
        rules.some((rule) => rule.strategy === "Keep")
      if (owner.source === "system" || keepsFormValue)
        throw new WriterEvidenceError()
      return
    }
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) !== Array.isArray(evidence)
    )
      throw new WriterEvidenceError()

    if (Array.isArray(value)) {
      if (Array.isArray(evidence) && evidence.length !== value.length)
        throw new WriterEvidenceError()
      return
    }
    // No child is visited for an empty object, so check its own writer.
    if (
      owner.source === "system" &&
      Object.keys(value).length === 0 &&
      record(evidence)["$"] !== owner.stepPath
    )
      throw new WriterEvidenceError()
  }

  const answer = (
    value: unknown,
    rules: readonly Rule[],
    depth: number,
    evidence?: unknown,
  ): unknown => {
    const owner = rules[0]
    if (depth > 0 && owner && owner.source !== "item")
      assertWriterEvidence(owner, rules, value, evidence)
    const leaf = rules.find((r) => r.path.length === depth)
    if (value === null && owner && owner.source !== "form") {
      const allowed =
        leaf && leaf.strategy !== "EmptyObject"
          ? leaf.nullable
          : owner.nullableContainers?.includes(depth)
      if (!allowed) throw new Error("Unexpected null answer")
    }
    if (leaf) {
      if (rules.length !== 1) throw new Error("Ambiguous state path")
      if (value === null) return null
      if (leaf.strategy === "EmptyObject") {
        if (Object.keys(record(value)).length)
          throw new Error("Unexpected object fields")
        return {}
      }
      if (
        typeof value !== leaf.valueType.toLowerCase() ||
        (typeof value === "number" && !Number.isFinite(value))
      )
        throw new Error("Unexpected answer type")
      switch (leaf.strategy) {
        case "Keep":
          return value
        case "Null":
          return null
        case "Redact":
          return "[redacted]"
        case "SyntheticEmail":
          return email(text(value), leaf.domain)
        case "SyntheticName":
          return name(text(value), leaf.domain)
        case "PseudonymousIdentifier":
          return identifier(text(value), leaf)
      }
    }
    if (depth > 0 && !rules.length) throw new Error("Unknown state path")
    if (value === null) return null
    if (rules.some((r) => r.path[depth] === null)) {
      if (!Array.isArray(value) || !rules.every((r) => r.path[depth] === null))
        throw new Error("Unexpected repeated answer")
      return value.map((item, index) =>
        answer(
          item,
          rules,
          depth + 1,
          Array.isArray(evidence) ? evidence[index] : evidence,
        ),
      )
    }
    return Object.fromEntries(
      Object.entries(record(value)).map(([key, child]) => {
        // Nested writer maps reserve $ for the empty object itself.
        const writerKey = depth > 0 && key.startsWith("$") ? `$${key}` : key
        return [
          key,
          answer(
            child,
            rules.filter((r) => r.path[depth] === key),
            depth + 1,
            typeof evidence === "string"
              ? evidence
              : evidence &&
                  typeof evidence === "object" &&
                  Object.hasOwn(evidence, writerKey)
                ? Reflect.get(evidence, writerKey)
                : undefined,
          ),
        ]
      }),
    )
  }

  const item = (
    json: string,
    processPath: string,
    stepPath: string,
  ): string | null => {
    const owner = policy?.rules.filter(
      (rule) => rule.processPath === processPath && rule.stepPath === stepPath,
    )
    const rules = owner?.filter((rule) => rule.source === "item") ?? []
    // Exclude undeclared form inputs, including those of empty forms.
    if (!rules.length && forms.get(processPath)?.has(stepPath)) return null
    if (!owner?.length) throw new Error("Unmatched Todo step")
    if (!rules.length) throw new Error("Unexpected Todo input")
    return JSON.stringify(answer(JSON.parse(json), rules, 1))
  }

  const state = (
    json: string,
    processPath: string,
    writers: string | null,
  ): string => {
    const rules = policy?.rules.filter(
      (rule) => rule.processPath === processPath && rule.source !== "item",
    )
    const formPaths = forms.get(processPath)
    if (
      !rules ||
      (!formPaths && !policy?.systemProcesses.includes(processPath))
    )
      throw new Error("Unmatched process")
    const input = record(JSON.parse(json))
    const evidence = writers === null ? {} : record(JSON.parse(writers))
    const identities = input["_completionIdentity"]
    delete input["_completionIdentity"]
    // Deferred plugins reserve this subtree for delivery tracking, not answers.
    delete input["_internal"]
    const output = record(answer(input, rules, 0, evidence))
    if (identities !== undefined) {
      output["_completionIdentity"] = Object.fromEntries(
        Object.entries(record(identities)).map(([path, entry]) => {
          if (!formPaths?.has(path)) throw new Error("Unknown completion step")
          const person = record(entry)
          return [
            path,
            {
              userId: token("pf_user", text(person["userId"])),
              providerUserId: token(
                "pf_provider_user",
                text(person["providerUserId"]),
              ),
              email: email(text(person["email"])),
              name: name(text(person["name"])),
            },
          ]
        }),
      )
    }
    return JSON.stringify(output)
  }
  return { token, identifier, email, actor, name, state, item }
}
