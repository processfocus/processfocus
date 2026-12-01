@localhost-only
Feature: Connect an MCP client on the cloud Backend

  @timeout:180000
  Scenario: A cloud Backend customer connects, calls a tool, and revokes the connection
    Then a cloud Backend customer can use and revoke an MCP connection

  @timeout:180000
  Scenario: A controlled SSO account blocked by Cedar can deny without granting access
    Then the cloud Backend reports the policy and ownership denials
