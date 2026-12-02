# @processfocus/cloud-deploy

Configure a Process Focus Cloud deployment that uses a Git branch or commit.
Install `@processfocus/cloud-deploy` and export `cloudDeploy` from
`src/cloud-deploy.ts`:

```ts
import { CloudDeploy } from "@processfocus/cloud-deploy"

export const cloudDeploy = new CloudDeploy({ platformRef: "trunk" })
```

Set `platformSource: "public"` to select a ref from the public mirror. `pfcli
deploy` sets `PF_ENV` to the target environment before loading this module.
Omit the module to deploy using the installed npm release of `processfocus`.
