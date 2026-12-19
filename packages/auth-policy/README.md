# @pf/auth-policy

Defines the shared authorization service, principal/resource model, and Cedar
schema and default policies. Policy evaluation is provided by
[`@pf/auth-local-cedar`](../auth-local-cedar/README.md).

Applications ask whether a principal may perform an action on a resource.
Organisation policies build on the shared defaults. Cedar permits add access;
an applicable forbid takes precedence over every permit.

Provider Users are identified by their login email in Cedar, rather than by
generated database IDs. Roles describe current authority; authentication alone
does not grant access.

## Delegation issuance and owner listing

Listing Delegations and issuing their secrets are independently authorized.
Organisations explicitly grant these capabilities. Policies can also require
human-session provenance or fresh passkey evidence; refresh does not renew that
evidence. To narrow an existing permit, use a forbid rather than another permit.

See [delegated access](../../docs/authentication/delegated-access.md) for the
lifecycle, and the [Cedar schema](./cedar/schema.cedarschema) and
[default policies](./cedar/policies.cedar) for the current authorization model.

## GraphQL operation checks

After credential acceptance, each root field supplies `context.graphql` to
Cedar. Its `field` is the schema coordinate (for example,
`Mutation.createInvitation`), never the client's alias. Its `kind` is
`query`, `mutation` or `subscription`. The `caller` distinguishes `human`,
`delegation`, ordinary `client`, `aws` request proof and `workload` federation.
`clientUserId` comes from the accepted machine session. The runtime supplies
`graphql.project`, `context.environment` and `context.stage`. Hosted GraphQL
requires `PF_STAGE_RESOLVED=true` from synthesis for `graphql.stageResolved`:
an environment name substituted for a missing stage cannot enable setup.
The invitation exception compares `graphql.normalizedStage` (trimmed and
lowercased), preserving the original `context.stage` for other policies.

These facts accompany the existing field or Application feature check and
the live Step check for generated process mutations. Exceptions to a forbid
still require a permit. For scoped workloads, require both
`context.oauthScopes` and live grants as in [ADR 0048](../../docs/adr/0048-workload-oauth-scopes-are-cedar-context.md).
The shared policies restrict `cleanupDemoE2e` to the matching CI identity and
target, even outside Demo. The resolver independently checks the database.

The issuer validates credentials without Cedar. Protected transports verify
signatures, audience, replay, ownership and deadlines, and enforce bounded
handoff readiness. GraphQL checks subscriptions before opening the source
and again on delivery. Hosted admission can use
`canSubscribeToGraphQLField` from `@pf/graphql-api` with the freshly accepted
session and trusted schema field, tag and feature; the transport still owns
session refresh and expiry.

AppSync also checks two subscription coordinates that are not GraphQL
fields: `Subscription.consoleProjects` for Console projection tickets and
`Subscription.deployProgress` for the deployment owner's channel. Both
require a human caller and a Cedar permit. The default untagged-field
policy permits Provider Users with roles. If you restrict subscriptions
to an explicit list, include these coordinates for the intended users.
The ticket, recipient and deployment checks still apply.

Deploy the runtime, Cedar schema, default policies and organisation policies
as one versioned bundle. Check both allowed and denied operations on the new
version before switching traffic. Restart policy consumers and reconnect
subscriptions: policy hot reload cannot update the schema. Never run the new
plugin against old policies that lack the vetoes. Roll back the whole bundle
together.
