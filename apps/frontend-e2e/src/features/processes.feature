Feature: Processes

  Scenario: Authenticated user can see processes
    Given I am authenticated as provider user "ci@example.com"
    When I visit the processes page
    Then I should see the "Purchase Request" process

  Scenario: Authenticated user can start a process from the mobile catalog action
    Given I am authenticated as provider user "ci@example.com"
    And I am using a mobile viewport
    When I visit the processes page
    Then I should see the mobile processes catalog
    When I start the "Purchase Request" process from the mobile catalog action
    Then I should be on a process start page

  @localhost-only @live-browser-forms @timeout:180000
  Scenario: A Process removed by a save disappears from an already-open catalog
    Given I can edit the disposable watched organisation
    And I am authenticated as provider user "ci@example.com"
    When I save a catalog test Process
    And I visit the processes page
    Then I should see the "Live Catalog Probe" process
    When I complete an execution of the catalog test Process
    And I remove the catalog test Process while the catalog is open
    Then the open catalog and GraphQL should omit the removed Process
    And the completed execution of the removed Process should still be available

  @localhost-only @live-browser-forms @timeout:180000
  Scenario: A failed organisation save keeps the last-good revision usable
    Given I can edit the disposable watched organisation
    And I am authenticated as provider user "ci@example.com"
    When I save a catalog test Process
    And I visit the processes page
    Then I should see the "Live Catalog Probe" process
    When I save a syntax error in the organisation
    Then the Dashboard should show the failed import
    And I should see the "Live Catalog Probe" process
    When I complete an execution of the catalog test Process
    And I correct the organisation save
    Then the Dashboard should clear the failed import
    And I should see the "Recovered Catalog Probe" process
    And the open catalog and GraphQL should omit the removed Process

  @localhost-only @live-browser-forms @timeout:180000
  Scenario: Start and submit forms after saving organisation changes
    Given I can edit the disposable watched organisation
    And I am authenticated as provider user "ci@example.com"
    When I visit the processes page
    Then I should see the "Purchase Request" process
    When I save a new form-first process and a List create form
    Then I should see the "Live Form Request" process
    When I start the "Live Form Request" process
    And I fill the form field "Live subject" with "First request"
    And I submit the process form
    And I visit the to-dos page
    Then I should see a todo for "Review live request"
    When I visit the purchase orders list
    And I create a purchase order using "Order item" with value "Live initial order"
    And I save edits to the shared process and List forms
    And I create a purchase order using "New order item" with value "Live revised order"
    And I open the purchase order for "Live initial order"
    Then I should see the form field "Edit order item"
    When I fill the form field "Edit order item" with "Live edited order"
    And I save the edited purchase order
    Then I should see "Live edited order" in the purchase orders list
    When I visit the processes page
    Then I should see the "Live Form Request" process
    And I start the "Live Form Request" process
    And I fill the form field "Live subject" with "Second request"
    And I fill the form field "Live detail" with "Added after the first save"
    And I submit the process form
