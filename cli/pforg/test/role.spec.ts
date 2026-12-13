import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { cleanupTempPathSync } from "../../../scripts/test-temp.mjs"
import { expect, test } from "bun:test"

const email = "user@example.test"
const rolePath = "/Customer"
const token = "pforg-role-test-token"

const runRole = async (
  operation: "grant" | "revoke" | "list",
  response: unknown,
) => {
  const root = mkdtempSync(join(tmpdir(), "pforg-role-"))
  const requests: unknown[] = []
  const server = Bun.serve({
    hostname: "localhost",
    port: 0,
    fetch: async (request) => {
      requests.push({
        path: new URL(request.url).pathname,
        auth: request.headers.get("authorization"),
        body: await request.json(),
      })
      return Response.json(response)
    },
  })
  try {
    writeFileSync(
      join(root, ".graphql-port.json"),
      JSON.stringify({ port: server.port }),
    )
    const credentialsPath = join(root, "credentials.json")
    writeFileSync(
      credentialsPath,
      JSON.stringify({
        version: 1,
        baseUrl: "http://localhost:3000",
        accessToken: token,
        expiresAt: "2999-01-01T00:00:00.000Z",
        loginAt: "2026-01-01T00:00:00.000Z",
      }),
    )
    const child = Bun.spawn(
      [
        process.execPath,
        resolve(import.meta.dir, "../src/main.ts"),
        "role",
        operation,
        "--email",
        email,
        ...(operation === "list" ? [] : ["--role", rolePath]),
      ],
      {
        env: {
          ...process.env,
          PFORG_CREDENTIALS_PATH: credentialsPath,
          PF_RUNTIME_ROOT: root,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect(stdout + stderr).not.toContain(token)
    return { stdout, stderr, exitCode, requests }
  } finally {
    server.stop(true)
    cleanupTempPathSync(root)
  }
}

test.each([
  {
    operation: "grant",
    flag: "alreadyHadRole",
    unchanged: false,
    message: "granted",
  },
  {
    operation: "grant",
    flag: "alreadyHadRole",
    unchanged: true,
    message: "already had role",
  },
  {
    operation: "revoke",
    flag: "didNotHaveRole",
    unchanged: false,
    message: "revoked",
  },
  {
    operation: "revoke",
    flag: "didNotHaveRole",
    unchanged: true,
    message: "did not have role",
  },
] as const)(
  "prints $message after $operation",
  async ({ operation, flag, unchanged, message }) => {
    const result = await runRole(operation, {
      data: {
        result: { success: true, email, rolePath, unchanged, error: null },
      },
    })
    expect(result).toMatchObject({
      exitCode: 0,
      stdout: `${email}: ${message} ${rolePath}\n`,
      stderr: "",
    })
    expect(result.requests).toEqual([
      {
        path: "/graphql",
        auth: `Bearer ${token}`,
        body: {
          query: expect.stringMatching(
            new RegExp(
              `${operation}ProviderUserRole.*\\s+.*unchanged: ${flag}`,
            ),
          ),
          variables: { email, rolePath },
        },
      },
    ])
  },
)

test("lists role paths for the requested email", async () => {
  const result = await runRole("list", {
    data: { providerUserRolePaths: ["/Customer", "/Employee"] },
  })
  expect(result).toMatchObject({
    exitCode: 0,
    stdout: '["/Customer","/Employee"]\n',
    stderr: "",
  })
  expect(result.requests).toEqual([
    {
      path: "/graphql",
      auth: `Bearer ${token}`,
      body: {
        query: expect.stringContaining("providerUserRolePaths(email: $email)"),
        variables: { email },
      },
    },
  ])
})

test.each([
  {
    operation: "grant",
    response: {
      data: {
        result: {
          success: false,
          email,
          rolePath,
          unchanged: false,
          error: "ROLE_NOT_FOUND",
        },
      },
    },
    message: `Role not found: ${rolePath}`,
  },
  {
    operation: "list",
    response: { data: { providerUserRolePaths: null } },
    message: `Provider user not found: ${email}`,
  },
  {
    operation: "revoke",
    response: { errors: [{ message: "Not authorized: administerUsers" }] },
    message: "Not authorized: administerUsers",
  },
] as const)(
  "$operation reports failure: $message",
  async ({ operation, response, message }) => {
    const result = await runRole(operation, response)
    expect(result).toMatchObject({ exitCode: 1, stdout: "" })
    expect(result.stderr).toContain(message)
  },
)
