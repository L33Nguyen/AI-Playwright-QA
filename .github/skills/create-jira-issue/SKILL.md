---
name: create-jira-issue
description: Create a Jira Task from a reviewed QA test case. Use when publishing approved test cases to Jira.
disable-model-invocation: true 

#Note: The above setting prevents the AI model from auto-invoking this skill; it only runs when a human explicitly triggers it with /create-jira-issue

---

# Objective

Publish a reviewed test case to Jira.

## Required Inputs

- Test case ID
- Existing test case JSON file
- Configured Jira integration

## Instructions

1. Read the requested test case.
2. Validate all required fields.
3. Run the Jira client preview command.
4. Display the proposed Jira task.
5. Check for duplicate tasks.
6. Request explicit human approval.
7. After approval, run the creation command.
8. Allow the user to complete terminal confirmation.
9. Verify the created issue.
10. Return the actual issue key and URL.

## Commands

Preview:

npx tsx src/integrations/jira-client.ts preview <ID>

Create:

npx tsx src/integrations/jira-client.ts create <ID> --execute

## Constraints

- Never expose credentials.
- Never print the contents of .env.
- Never bypass approval.
- Never create duplicate issues intentionally.
- Stop when validation fails.
- Do not invent Jira issue keys.
- Do not automatically retry failed creation.

## Expected Output

- Test case ID
- Jira issue key
- Jira issue URL
- Creation status
- Verification result