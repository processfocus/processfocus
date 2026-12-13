# Process Focus

Source-available toolkit for modelling and executing business processes.

## Prerequisites

Install [Bun](https://bun.sh/).

## Install the sample project

Run this command from a directory outside any existing JavaScript
project. Replace `admin@example.com` with the email address you want
to invite as the first administrator.

```sh
bunx --package @processfocus/cli@latest pfcli init ./my-first-org \
  --identity-provider passkey --email admin@example.com
```

This creates the sample project in a new `my-first-org` directory.

## Run the local Dashboard

`cd` to that directory, and start your project:

```sh
cd my-first-org
bun run dev
```

On the first run, your browser opens the passkey registration page. Click
**Create passkey** and follow the prompts to sign in to the local Dashboard.

![My First Org Dashboard after sign-in, showing no executions in progress.](apps/www/public/images/docs/my-first-org-dashboard.webp)

### Administrator role

Note that Process Focus does not have a concept of a privileged first
user, or a privileged role Administrator. So this sample project
creates an **Administrator** role with broad permissions, but you can
limit any role to exactly the permissions you want it to have.

### Firefox on Linux

Firefox on Linux currently does not support passkeys natively. See
[Passkeys in
Firefox](https://processfocus.com/docs/reference/authentication/passkeys/#passkeys-in-firefox)
for setup instructions.

## The Todo process

Your new organisation includes a **Todo** process in the **Operations**
department. An employee creates a task with a title and description, then a
manager acknowledges the task and marks it complete.

## Documentation

The full [Process Focus documentation is here](https://www.processfocus.com/docs/).

## Why Process Focus

Model who does the work alongside how it gets done. Then run that model and
give your team a Dashboard to work from.

- **Assign work to roles, not individuals.** Model your departments, business
  roles, and workflows together so each step has a clear owner even when
  people change roles.
- **Review process changes like code.** Define steps, decisions, and forms in
  type-safe TypeScript and version them alongside your application.
- **Give people one place to get work done.** The built-in Dashboard lets
  employees start processes, complete assigned tasks, and track progress.
  Forms are generated from your process definitions.
- **Use your existing sign-in and control who can do what.** Connect an SSO
  provider or use passkeys, and define who can start, view, or act on a
  process with fine-grained authorisation policies.
- **Set deadlines in business days.** Use your business calendar for SLAs
  so a two-day turnaround doesn't count the weekend.
- **Choose where it runs.** Develop and test locally, then deploy to your own
  infrastructure or Process Focus Cloud.
- **Control everything via MCP.** Connect a Process Focus system via
  MCP to your favourite agent, and it can do whatever you can
  do. Process Focus tracks agent changes as a subprincipal of you, so
  it's always clear if something was done by an agent on your behalf.

## License

See [LICENSE.md](LICENSE.md) for the O'Saasy license.
