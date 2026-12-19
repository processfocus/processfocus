// Account recovery is deliberately denied by default. The Cloud Backend's
// custom policy explicitly grants recoverProviderUser to human Administrators;
// ordinary user-administration or deployment authority must not imply recovery.

// Ordinary work includes humans and their distinct Delegations.
// Roles are explicit trusted facts, not inherited attributes.
// Provider users can complete a step if they have the step's role.
// Direct assignment narrows this default grant to the assignee.
permit (
    principal,
    action == PF::Action::"complete",
    resource is PF::Step
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    resource has role &&
    principal has roles &&
    principal.roles.contains(resource.role)
}
unless {
    context has assignedTo && !(principal in context.assignedTo)
};

// Provider users can correct Public Completion delivery failures through a
// distinct action. Callers choose the responsible or execution-failure role
// candidate when constructing the Step resource.
permit (
    principal,
    action == PF::Action::"publicCompletionCorrection",
    resource is PF::Step
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    resource has role &&
    principal has roles &&
    principal.roles.contains(resource.role)
}
unless {
    context has assignedTo && !(principal in context.assignedTo)
};

// Service accounts with a requested role can complete unassigned role todos.
// Directly assigned todos stay provider-user-owned by default.
permit (
    principal is PF::ServiceAccount,
    action == PF::Action::"complete",
    resource is PF::Step
)
when {
    context has todoId &&
    resource has role &&
    principal.roles.contains(resource.role) &&
    !(context has assignedTo)
};

// Provider users can modify submitted form fields if they have the field's role.
permit (
    principal,
    action == PF::Action::"modifyField",
    resource is PF::FormField
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    resource has role &&
    principal.roles.contains(resource.role)
};

// Public todo links can complete only the todo embedded in the encrypted token.
// The principal comes from the verified token; context identifies the actual work.
permit (
    principal is PF::PublicLink,
    action == PF::Action::"complete",
    resource is PF::Step
)
when {
    context has todoId &&
    principal.todoId == context.todoId
};

// Provider users can login if they have at least one role.
permit (
    principal,
    action == PF::Action::"login",
    resource is PF::Application
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    principal.roles.isEmpty() == false
};

// Provider users can request any role they already have.
// Normally they see / can do anything for all the roles they have,
// this allows them to limit their view.
permit (
    principal,
    action == PF::Action::"requestRole",
    resource is PF::Role
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    principal.roles.contains(resource)
};

// Selecting the represented Provider User is ordinary form work.
permit (
    principal,
    action == PF::Action::"selectSelf",
    resource is PF::ProviderUser
)
when {
    (principal is PF::ProviderUser && principal == resource) ||
    (principal is PF::Delegation && principal.owner == resource)
};

// actOnBehalfOf has no default permit; custom deployment policies may grant it
// to selected users or service accounts.

// This is only a restriction on otherwise authorized roles. Organisations can
// forbid particular roles here without removing ordinary customer permissions.
permit (
    principal,
    action == PF::Action::"useRoleWithoutWorkspaceSignIn",
    resource is PF::Role
);

// Provider users can view executions they started.
permit (
    principal,
    action == PF::Action::"view",
    resource is PF::Execution
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    resource has startedBy &&
    principal in resource.startedBy
};

// restart has no default permit; custom deployment policies may grant it.

// skipScheduleWaits has no default permit; custom deployment policies must
// explicitly grant it on the selected Process. Ordinary start permission is
// still required independently.

// Provider users with roles can access untagged or provider-user GraphQL fields.
permit (
    principal,
    action in [PF::Action::"query", PF::Action::"mutation", PF::Action::"subscription"],
    resource is PF::GraphQLField
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    principal.roles.isEmpty() == false &&
    (
        !(resource has tag) ||
        resource.tag == "providerUser"
    )
};

// A tenant permit is still required. Unscoped clients can replicate only
// Process and Todo; deployment credentials can only watch execution progress.
forbid (principal is PF::ServiceAccount, action == PF::Action::"subscription", resource)
unless {
    (!(context has workloadGrants) && context.oauthScopes.isEmpty() &&
     [PF::GraphQLField::"Subscription.streamProcess",
      PF::GraphQLField::"Subscription.streamTodo"].contains(resource)) ||
    (resource == PF::GraphQLField::"Subscription.streamExecution" &&
     context.federatedSession && context has workloadGrants &&
     context.oauthScopes.containsAny(["deploy", "destroy-environment", "database-upload"]) &&
     ((context.workloadGrants.owner == "project" &&
       context.workloadGrants has enabled && context.workloadGrants.enabled &&
       context.workloadGrants has permissions &&
       context.workloadGrants.permissions.containsAll(context.oauthScopes)) ||
      (context.workloadGrants.owner == "operator" &&
       ((context.oauthScopes.contains("deploy") &&
         context.workloadGrants has deploymentProjects &&
         !context.workloadGrants.deploymentProjects.isEmpty()) ||
        (context.oauthScopes.contains("database-upload") &&
         context.workloadGrants has databaseTransferProjects &&
         !context.workloadGrants.databaseTransferProjects.isEmpty())))))
};

// AppSync-only operations require a human in addition to the transport's
// ticket or deployment owner binding.
forbid (principal, action == PF::Action::"subscription", resource)
when {
    [PF::GraphQLField::"Subscription.consoleProjects",
     PF::GraphQLField::"Subscription.deployProgress"].contains(resource)
}
unless { principal is PF::ProviderUser && context has graphql && context.graphql.caller == "human" };

// Root operation vetoes apply even under broad organisation permits. Feature
// fields target Application, so use the schema field in the request context.
forbid (principal, action, resource)
when {
    context has graphql &&
    context.graphql.caller == "aws" &&
    (context.graphql.kind == "subscription" ||
     ["Mutation.requestRole", "Query.subscriptionTransport",
      "Mutation.requestUploadUrl", "Mutation.requestDatabaseUploadUrl"].contains(context.graphql.field))
};

forbid (principal, action, resource)
when {
    context has graphql &&
    (context.graphql.caller == "aws" || context.federatedSession) &&
    (["Query.requestDownloadUrl", "Mutation.exportListCsv"].contains(context.graphql.field) ||
     action == PF::Action::"databaseShell")
};

forbid (principal, action in [
    PF::Action::"administerUsers",
    PF::Action::"administerOAuthProviders",
    PF::Action::"administerProjectStageConfig"
], resource)
when {
    context has graphql && context.graphql.kind == "mutation" &&
    (context.graphql.caller == "aws" || context.federatedSession)
}
unless {
    context has graphql && action == PF::Action::"administerUsers" &&
    (context.graphql.field == "Mutation.updateNotificationPreferences" ||
     (context.graphql.caller == "workload" && context.federatedSession &&
      context.graphql.stageResolved &&
      !["", "production", "prod"].contains(context.graphql.normalizedStage) &&
      ["Mutation.createInvitation", "Mutation.generateRegistrationLink"].contains(context.graphql.field)))
};

// The system mutation exists even without Demo's policies. A broad permit
// must not allow other callers to run destructive fixture cleanup.
forbid (principal, action == PF::Action::"cleanupDemoE2e", resource)
unless {
    context has graphql && context.graphql.field == "Mutation.cleanupDemoE2e" &&
    ((context.graphql.project == "" && ["", "local"].contains(context.environment) &&
      principal == PF::ServiceAccount::"ci-pipeline" && context.graphql.caller == "client") ||
     (context.graphql.project == "0000-0000-0001" && context.environment == "dev" &&
      principal == PF::ServiceAccount::"github-demo-ci-pipeline" &&
      context.graphql.caller == "workload" && context.federatedSession))
};

// The Backend permits its Dashboard separately. A client name alone does
// not establish that the credential was issued to the Dashboard application.
forbid (principal, action, resource is PF::GraphQLField)
when {
    [PF::GraphQLField::"Query.deploymentProbe",
     PF::GraphQLField::"Mutation.startDeploymentProbe"].contains(resource)
}
unless {
    context has graphql && context.graphql.caller == "client" &&
    (principal == PF::ServiceAccount::"frontend" ||
     (principal == PF::ServiceAccount::"dashboard" &&
      context.graphql has clientUserId && context.graphql.clientUserId == "frontend:dashboard"))
};

// Frontend service account can invoke and read inert deployment probes.
permit (
    principal == PF::ServiceAccount::"frontend",
    action == PF::Action::"query",
    resource == PF::GraphQLField::"Query.deploymentProbe"
);

permit (
    principal == PF::ServiceAccount::"frontend",
    action == PF::Action::"mutation",
    resource == PF::GraphQLField::"Mutation.startDeploymentProbe"
);

// Frontend service account can read bootstrap organization and Cedar policy data.
permit (
    principal == PF::ServiceAccount::"frontend",
    action == PF::Action::"query",
    resource == PF::GraphQLField::"Query.org"
);

permit (
    principal == PF::ServiceAccount::"frontend",
    action == PF::Action::"query",
    resource == PF::GraphQLField::"Query.cedarPolicies"
);

permit (
    principal == PF::ServiceAccount::"frontend",
    action in [PF::Action::"query", PF::Action::"mutation"],
    resource is PF::GraphQLField
)
when {
    resource has step && resource.step.embedded && resource.step.startsProcess
};

// Fixed public entrypoints still authorize the step, address or token in their resolver.
permit (
    principal == PF::ServiceAccount::"frontend",
    action == PF::Action::"query",
    resource is PF::GraphQLField
)
when {
    [
        PF::GraphQLField::"Query.embeddedFormMetadata",
        PF::GraphQLField::"Query.lookupSuggestions",
        PF::GraphQLField::"Query.calendarSlots",
        PF::GraphQLField::"Query.publicTodo",
        PF::GraphQLField::"Query.publicTodoLookupSuggestions",
        PF::GraphQLField::"Query.publicTodoCalendarSlots",
        PF::GraphQLField::"Query.anonymousPage",
        PF::GraphQLField::"Query.anonymousPageLookup"
    ].contains(resource)
};

permit (
    principal == PF::ServiceAccount::"frontend",
    action == PF::Action::"mutation",
    resource is PF::GraphQLField
)
when {
    [
        PF::GraphQLField::"Mutation.submitAnonymousPage",
        PF::GraphQLField::"Mutation.completePublicTodo",
        PF::GraphQLField::"Mutation.requestFreshPublicTodoLink"
    ].contains(resource)
};

permit (
    principal == PF::ServiceAccount::"frontend",
    action == PF::Action::"viewEmbeddedForm",
    resource is PF::Step
)
when {
    resource.embedded && resource.startsProcess
};

permit (
    principal == PF::ServiceAccount::"frontend",
    action == PF::Action::"complete",
    resource is PF::Step
)
when {
    resource.embedded
};

// Scheduler service account can invoke cron-tagged start mutations only.
permit (
    principal == PF::ServiceAccount::"scheduler",
    action == PF::Action::"mutation",
    resource is PF::GraphQLField
)
when {
    resource has tag && resource.tag == "cron"
};

// Scheduler starts system-owned cron processes through the normal start-step
// authorization path. Only role-less system starts with a cron schedule are
// allowed by default, even when a different start has no GraphQL field check.
permit (
    principal == PF::ServiceAccount::"scheduler",
    action == PF::Action::"complete",
    resource is PF::Step
)
when {
    resource.startsProcess &&
    !(resource has role) &&
    context has cronStart && context.cronStart
};

// Provider users can access a List if they have one of the list's allowed roles.
permit (
    principal,
    action == PF::Action::"view",
    resource is PF::List
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    principal.roles.containsAny(resource.roles)
};

// Provider users can update a List if they have one of the list's allowed roles.
permit (
    principal,
    action == PF::Action::"update",
    resource is PF::List
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    principal.roles.containsAny(resource.roles)
};

// File owners can download their own files.
permit (
    principal,
    action == PF::Action::"download",
    resource is PF::File
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    principal in resource.owner
};

// File owners can delete their own files.
permit (
    principal,
    action == PF::Action::"delete",
    resource is PF::File
)
when {
    (principal is PF::ProviderUser || principal is PF::Delegation) &&
    principal in resource.owner
};
// Step catalogs and form previews check the ordinary completion policy without
// authorizing submission. Only those query resolvers supply inspectingStep.
forbid (principal is PF::Delegation, action, resource)
when { principal.viewOnly }
unless {
    action in PF::Action::"viewOnlyAllowed" ||
    (action in [PF::Action::"complete", PF::Action::"publicCompletionCorrection"] &&
     context has inspectingStep && context.inspectingStep)
};

// Humans can only mint for themselves; Delegations cannot mint at all.
forbid (
    principal is PF::ProviderUser,
    action == PF::Action::"issueDelegationSecret",
    resource is PF::ProviderUser
)
unless { principal == resource };

forbid (
    principal is PF::Delegation,
    action in [PF::Action::"issueDelegationSecret", PF::Action::"replaceDelegation"],
    resource
);

forbid (
    principal is PF::ProviderUser,
    action == PF::Action::"replaceDelegation",
    resource is PF::Delegation
)
unless { principal == resource.owner };

permit (
    principal is PF::ProviderUser,
    action in [PF::Action::"renameDelegation", PF::Action::"replaceDelegation", PF::Action::"revokeDelegation"],
    resource is PF::Delegation
)
when { principal == resource.owner };

// Human administrators can inspect and revoke other owners' delegated access,
// but do not automatically gain rename, issuance, or replacement authority.
permit (
    principal is PF::ProviderUser in PF::Role::"/Administrator",
    action == PF::Action::"listDelegationTokens",
    resource is PF::ProviderUser
)
when { principal != resource };

permit (
    principal is PF::ProviderUser in PF::Role::"/Administrator",
    action == PF::Action::"revokeDelegation",
    resource is PF::Delegation
);

// List creation has no default grant. Organisations explicitly permit
// PF::Action::"create" on opted-in PF::List resources.

// Assignment checks are additional to the mandatory administerUsers gate.
permit (
    principal,
    action == PF::Action::"revokeRole",
    resource is PF::RoleAssignment
);
