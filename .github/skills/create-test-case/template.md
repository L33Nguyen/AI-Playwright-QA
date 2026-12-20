
# Test Case Template

| Field | Data Type | Description |
|---|---|---|
| id | String | Unique test case ID |
| requirementId | String | Related requirement ID |
| title | String | Test case objective |
| preconditions | Array of strings | Required initial conditions |
| steps | Array of strings | Test execution steps |
| expectedResult | String | Measurable expected behavior |
| automationCandidate | Boolean | Suitable for automation |
| executionStatus | String | Default: Not Run |

## Output Format
Generate a valid JSON array containing all required fields.
