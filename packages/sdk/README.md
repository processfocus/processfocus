# Process Focus

Source-available toolkit for modelling and executing business processes.

## Usage

### New project

To set up a new project, run `pfcli init` with your administrator email address:

```sh
bunx --package @processfocus/cli@latest pfcli init ./my-first-org \
  --identity-provider passkey --email admin@example.com
```

`pfcli init` pins the SDK, local runtime and CLI to the same release.
Start the Dashboard with:

```sh
cd my-first-org
bun run dev
```

### Existing project

To add just the SDK, run this from the directory containing `package.json`:

```sh
bun add processfocus
```

The SDK depends on the core runtime and requires React `^19.3.1` as a peer dependency.

For local development with the Dashboard, install all three packages instead.
Use the same release for each package (here, `0.3.0`):

```sh
bun add --exact processfocus@0.3.0 @processfocus/runtime-local@0.3.0
bun add --dev --exact @processfocus/cli@0.3.0
```

Once your organisation is configured, start the local runtime from its directory:

```sh
bun run pf-runtime-local --dev --org .
```

## More information

See the [Process Focus documentation](https://www.processfocus.com/docs/) and the
[SDK examples for data classification and process triggers](examples/README.md).

## License

See [LICENSE.md](LICENSE.md) for the O'Saasy license.
