---
name: create-test-case
description: >
  Generate structured manual QA test cases from requirements or acceptance criteria.
  Use when designing test coverage for a software feature.
---

# Objective

Generate reusable and traceable test cases.

## Required Inputs

- Requirements file
- Feature name
- Output file location

## Instructions

1. Read the supplied requirements file.
2. Read and follow the create-test-case template
3. Extract requirement IDs.
4. Identify ambiguous or missing information.
5. Identify relevant test scenarios.
6. Generate test cases following the template.
7. Review coverage and remove duplicates.
8. Save the test cases as a JSON array.
9. Present a requirement coverage summary.

## Rules

- Do not invent business rules.
- Do not invent execution results.
- Report missing information separately.
- Do not create Jira issues.

## Expected Output

A valid JSON array of test cases. Include a summary of covered requirements and unresolved questions.

## Definition of Done

- Every test has a unique ID.
- Every test references a requirement.
- Every expected result is measurable.
- Generated JSON is valid.