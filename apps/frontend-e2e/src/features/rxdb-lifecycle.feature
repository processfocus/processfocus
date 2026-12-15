Feature: Dashboard local cache freshness

  Background:
    Given I am authenticated as provider user "employee-finance-manager@example.com" with roles "/Employee,/finance/Manager"
    When I visit the processes page
    And I wait for RxDB to populate local storage

  Scenario: A five-day-old cache is rebuilt from server truth
    When I start the "Purchase Request" process
    And I edit the purchase request item to "Initial value" and then "E2E RxDB Refresh Draft"
    And I record the current RxDB lifecycle and replication checkpoint
    And I make the current RxDB lifecycle marker exactly five days old
    And I reload the Dashboard without changing authentication
    Then the RxDB reset generation should advance once
    And the previous replication checkpoint should be replaced
    When I start the "Purchase Request" process
    Then the purchase request item should be "E2E RxDB Refresh Draft"

  Scenario: A competing first edit from an independent browser is reconciled
    When I start the "Purchase Request" process
    And I edit the purchase request item to "Prepare" and then "Discard me"
    And I start the "Purchase Request" process
    And I discard the saved purchase request
    And I start the "Purchase Request" process
    Then the purchase request item should be ""
    And a competing first edit in another browser should reopen the winning purchase request

  @rxdb-multitab
  Scenario: Concurrent tabs coordinate one reset generation and reload peers
    Given another tab is using the same organisation database
    When both tabs resume with a five-day-old lifecycle marker
    Then both tabs should reload onto one new reset generation
