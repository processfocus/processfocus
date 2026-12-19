// Administrators can complete any step.
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"complete",
    resource is PF::Step
);

// Administrators can investigate any process execution state.
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"view",
    resource is PF::Execution
);

// Administrators can administer users.
permit (
    principal is PF::ProviderUser in PF::Role::"/Administrator",
    action == PF::Action::"administerUsers",
    resource is PF::Application
);

// Administrators can administer identity provider settings.
permit (
    principal is PF::ProviderUser in PF::Role::"/Administrator",
    action == PF::Action::"administerOAuthProviders",
    resource is PF::Application
);

// Administrators can inspect process state.
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"showProcessState",
    resource is PF::Application
);

// Human administrators can inspect security policies and schema by default.
permit (
    principal is PF::ProviderUser in PF::Role::"/Administrator",
    action == PF::Action::"viewAuthorization",
    resource is PF::Application
);

// Human Administrators can see and issue their own Delegation Tokens. The
// ProviderUser type restriction prevents their Delegations inheriting this
// authority through the owner's Administrator role.
permit (
    principal is PF::ProviderUser in PF::Role::"/Administrator",
    action == PF::Action::"listDelegationTokens",
    resource is PF::ProviderUser
)
when { principal == resource };

permit (
    principal is PF::ProviderUser in PF::Role::"/Administrator",
    action == PF::Action::"issueDelegationSecret",
    resource is PF::ProviderUser
)
when {
    principal == resource &&
    (
        context.humanSession ||
        (
            context has humanAuthentication &&
            context.humanAuthentication.providerUserId == context.ownerProviderUserId &&
            context.humanAuthentication.method == "passkey"
        )
    )
};

// Administrators can request any organisation role.
permit (
    principal is PF::ProviderUser in PF::Role::"/Administrator",
    action == PF::Action::"requestRole",
    resource is PF::Role
);

// Administrators can abandon and restart work.
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"abandon",
    resource is PF::Step
);

permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"restart",
    resource is PF::Execution
);

// Administrators retain access to operational lists as they are introduced.
permit (
    principal in PF::Role::"/Administrator",
    action in [PF::Action::"view", PF::Action::"update", PF::Action::"delete"],
    resource is PF::List
);
