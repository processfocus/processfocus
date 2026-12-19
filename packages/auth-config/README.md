# @pf/auth-config

Organisation-authored authentication and authorization configuration: identity
providers, passkeys, machine clients, workload trust, and custom Cedar policies.

The process model declares this configuration. Authentication and authorization
services consume it through their runtime adapters.

See [`@pf/auth-api`](../auth-api/README.md) for authentication and
[`@pf/auth-policy`](../auth-policy/README.md) for authorization.

## Generated start policies

`generatedStartPolicies` builds permits from the current Organisation's
[Process Triggers](../../docs/adr/0047-process-triggers-use-cedar-principals.md)
and [Anonymous Pages](../../docs/features/anonymous-surfaces.md#anonymous-pages).
Each Anonymous Page principal uses its sole starting Form's normalized Step
path, never its address. For example, `PF::AnonymousPage::"/requests/Submit"`
gets `complete` only on `PF::Step::"/requests/Submit"` when
`resource.startsProcess && !(context has todoId)`. Custom forbids still apply.

Local organisation reload regenerates these grants; policy-file reload retains
the current registrations. `pfcli build` appends fresh grants to the packaged
`policies.cedar`, including when the organisation supplies its own replacement.
