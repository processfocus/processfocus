@localhost-only
Feature: Connect an MCP client after SSO sign-in

  @timeout:180000
  Scenario: OAuth renewal preserves the app's delegated access
    Then the SSO user can connect and renew a Delegation with its own lifetime
