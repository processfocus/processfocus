Feature: Executions browsing

  Background:
    Given I am authenticated as provider user "employee-finance-manager@example.com" with roles "/Employee,/finance/Manager"
    When I visit the processes page
    And I wait for RxDB to populate local storage

  Scenario: Authenticated user can browse execution list and detail
    When I start the "Purchase Request" process
    And I fill in the purchase request form with item "E2E Executions Browsing" and value "500"
    And I submit the process form
    And I visit the executions page
    Then I should see execution browsing for "Purchase Request"
    And the "Purchase Request" execution timestamps should cycle independently without opening it
    When I filter executions by "In Progress"
    Then I should see execution browsing for "Purchase Request"
    When I open the "Purchase Request" execution from the executions list
    Then I should see execution detail for "Purchase Request"
    And I should see process workflow information for "Purchase Request"
    When I view process workflow information for "Purchase Request"
    Then I should see the "Purchase Request" workflow diagram

  @localhost-only @live-browser-forms @timeout:180000
  Scenario: Recover a failed trigger start in Executions
    Given I can edit the disposable watched organisation
    And a trigger event has an invalid mapping
    And execution replication is delayed
    When I visit the executions page
    And I filter executions by "Failed"
    Then I can investigate the failed trigger start
    When I correct the trigger mapping
    And I retry the trigger start
    Then the started trigger stays visible until replication catches up
    And one completed execution shows the original trigger history
