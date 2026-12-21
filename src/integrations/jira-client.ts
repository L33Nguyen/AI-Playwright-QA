import "dotenv/config";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { z } from "zod";

const JiraEnvironmentSchema = z.object({
  JIRA_BASE_URL: z
    .string()
    .min(1, "JIRA_BASE_URL is required")
    .url("JIRA_BASE_URL must be a valid URL")
    .refine((value) => /^https?:\/\//i.test(value), "JIRA_BASE_URL must use HTTP or HTTPS"),
  JIRA_EMAIL: z.string().email("JIRA_EMAIL must be a valid email address"),
  JIRA_API_TOKEN: z.string().min(1, "JIRA_API_TOKEN is required"),
  JIRA_PROJECT_KEY: z
    .string()
    .min(1, "JIRA_PROJECT_KEY is required")
    .regex(/^[A-Z][A-Z0-9]*$/, "JIRA_PROJECT_KEY must contain uppercase letters and numbers"),
});

export const TestCaseSchema = z.object({
  id: z.string().trim().min(1),
  requirementId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  preconditions: z.array(z.string()),
  steps: z.array(z.string()),
  expectedResult: z.string().trim().min(1),
  automationCandidate: z.boolean(),
  executionStatus: z.string(),
});

export type TestCase = z.infer<typeof TestCaseSchema>;

export type JiraConfig = z.infer<typeof JiraEnvironmentSchema>;

export interface JiraIssue {
  id: string;
  key: string;
  self: string;
  fields?: {
    summary?: string;
    status?: { name?: string };
  };
}

export class JiraApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "JiraApiError";
  }
}

function getConfig(): JiraConfig {
  const parsed = JiraEnvironmentSchema.safeParse(process.env);

  if (!parsed.success) {
    const messages = parsed.error.issues.map((issue) => issue.message);
    throw new Error(`Invalid Jira configuration:\n- ${messages.join("\n- ")}`);
  }

  return {
    ...parsed.data,
    JIRA_BASE_URL: parsed.data.JIRA_BASE_URL.replace(/\/+$/, ""),
  };
}

function authorizationHeader(config: JiraConfig): string {
  return `Basic ${Buffer.from(`${config.JIRA_EMAIL}:${config.JIRA_API_TOKEN}`, "utf8").toString("base64")}`;
}

async function jiraRequest(
  config: JiraConfig,
  path: string,
  init: RequestInit = {},
): Promise<{ response: Response; body: unknown }> {
  const response = await fetch(`${config.JIRA_BASE_URL}/rest/api/3${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: authorizationHeader(config),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });

  let body: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!response.ok) {
    switch (response.status) {
      case 400:
        throw new JiraApiError("Jira rejected the request (HTTP 400).", 400);
      case 401:
        throw new JiraApiError("Jira authentication failed (HTTP 401).", 401);
      case 403:
        throw new JiraApiError("Jira denied access (HTTP 403).", 403);
      case 404:
        throw new JiraApiError("Jira resource was not found (HTTP 404).", 404);
      case 429: {
        const retryAfter = response.headers.get("Retry-After");
        throw new JiraApiError(
          `Jira rate limit reached (HTTP 429).${retryAfter ? ` Retry after ${retryAfter} seconds.` : ""} No automatic retry was performed.`,
          429,
        );
      }
      default:
        throw new JiraApiError(`Jira request failed (HTTP ${response.status}).`, response.status);
    }
  }

  return { response, body };
}

export function stableLabel(testCaseId: string): string {
  const normalized = testCaseId
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (!normalized) {
    throw new Error("A test case ID is required to derive a Jira label.");
  }

  return `qa-test-${normalized}`;
}

export async function testConnection(): Promise<{ accountId?: string; displayName?: string }> {
  const config = getConfig();
  const { body } = await jiraRequest(config, "/myself");
  const result = z
    .object({
      accountId: z.string().optional(),
      displayName: z.string().optional(),
    })
    .safeParse(body);

  if (!result.success) {
    throw new JiraApiError("Jira returned an unexpected response for /myself.");
  }

  return result.data;
}

export async function getProject(): Promise<{ id: string; key: string; name?: string }> {
  const config = getConfig();
  const { body } = await jiraRequest(config, `/project/${encodeURIComponent(config.JIRA_PROJECT_KEY)}`);
  const result = z
    .object({
      id: z.string(),
      key: z.string(),
      name: z.string().optional(),
    })
    .safeParse(body);

  if (!result.success) {
    throw new JiraApiError("Jira returned an unexpected project response.");
  }

  return result.data;
}

export async function getIssue(issueIdOrKey: string): Promise<JiraIssue> {
  const config = getConfig();
  const key = z.string().trim().min(1).parse(issueIdOrKey);
  const { body } = await jiraRequest(config, `/issue/${encodeURIComponent(key)}?fields=summary,status`);
  const result = z
    .object({
      id: z.string(),
      key: z.string(),
      self: z.string(),
      fields: z
        .object({
          summary: z.string().optional(),
          status: z.object({ name: z.string().optional() }).optional(),
        })
        .optional(),
    })
    .safeParse(body);

  if (!result.success) {
    throw new JiraApiError("Jira returned an unexpected issue response.");
  }

  return result.data;
}

function escapeJqlString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export async function findExistingTask(testCaseId: string): Promise<JiraIssue | null> {
  const testCase = z.object({ id: z.string().trim().min(1) }).parse({ id: testCaseId });
  const config = getConfig();
  const label = stableLabel(testCase.id);
  const jql = `project = "${escapeJqlString(config.JIRA_PROJECT_KEY)}" AND issuetype = Task AND labels = "${escapeJqlString(label)}"`;
  const searchParams = new URLSearchParams({
    jql,
    maxResults: "2",
    fields: "summary,status",
  });

  const { body } = await jiraRequest(config, `/search/jql?${searchParams.toString()}`);
  const result = z
    .object({
      issues: z.array(
        z.object({
          id: z.string(),
          key: z.string(),
          self: z.string(),
          fields: z
            .object({
              summary: z.string().optional(),
              status: z.object({ name: z.string().optional() }).optional(),
            })
            .optional(),
        }),
      ),
    })
    .safeParse(body);

  if (!result.success) {
    throw new JiraApiError("Jira returned an unexpected search response.");
  }

  return result.data.issues[0] ?? null;
}

function buildAdfDescription(testCase: TestCase): Record<string, unknown> {
  const preconditions = testCase.preconditions.map((item) => ({
    type: "paragraph",
    content: [{ type: "text", text: item }],
  }));
  const steps = testCase.steps.map((item) => ({
    type: "listItem",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: item }],
      },
    ],
  }));

  return {
    type: "doc",
    version: 1,
    content: [
      {
        type: "heading",
        attrs: { level: 3 },
        content: [{ type: "text", text: "Test Case Details" }],
      },
      {
        type: "paragraph",
        content: [{ type: "text", text: `Test Case ID: ${testCase.id}` }],
      },
      {
        type: "paragraph",
        content: [{ type: "text", text: `Requirement ID: ${testCase.requirementId}` }],
      },
      {
        type: "heading",
        attrs: { level: 3 },
        content: [{ type: "text", text: "Preconditions" }],
      },
      ...preconditions,
      {
        type: "heading",
        attrs: { level: 3 },
        content: [{ type: "text", text: "Steps" }],
      },
      { type: "orderedList", attrs: { order: 1 }, content: steps },
      {
        type: "heading",
        attrs: { level: 3 },
        content: [{ type: "text", text: "Expected Result" }],
      },
      {
        type: "paragraph",
        content: [{ type: "text", text: testCase.expectedResult }],
      },
    ],
  };
}

export async function createTask(testCaseInput: TestCase): Promise<{ key: string; browserUrl: string }> {
  const testCase = TestCaseSchema.parse(testCaseInput);
  const config = getConfig();
  const label = stableLabel(testCase.id);

  const payload = {
    fields: {
      project: { key: config.JIRA_PROJECT_KEY },
      summary: `[${testCase.id}] ${testCase.title}`,
      issuetype: { name: "Task" },
      labels: [label],
      description: buildAdfDescription(testCase),
    },
  };

  const { body } = await jiraRequest(config, "/issue", {
    method: "POST",
    body: JSON.stringify(payload),
  });

  const created = z
    .object({
      id: z.string(),
      key: z.string(),
      self: z.string(),
    })
    .safeParse(body);

  if (!created.success) {
    throw new JiraApiError("Jira accepted the POST but returned an unexpected issue response.");
  }

  const verified = await getIssue(created.data.key);
  if (verified.key !== created.data.key) {
    throw new JiraApiError("The created Jira issue could not be verified.");
  }

  return {
    key: verified.key,
    browserUrl: `${config.JIRA_BASE_URL}/browse/${encodeURIComponent(verified.key)}`,
  };
}

async function loadTestCase(testCaseId: string): Promise<TestCase> {
  const filePath = "test-cases/product-sorting.json";
  const raw = await readFile(filePath, "utf8");

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new Error(`Could not parse ${filePath}: invalid JSON.`);
  }

  const testCases = z.array(TestCaseSchema).parse(parsedJson);
  const match = testCases.find((testCase) => testCase.id === testCaseId);
  if (!match) {
    throw new Error(`Test case ${testCaseId} was not found in ${filePath}.`);
  }

  return match;
}

async function confirmCreation(testCaseId: string): Promise<boolean> {
  if (!input.isTTY || !output.isTTY) {
    return false;
  }

  const readline = createInterface({ input, output });
  try {
    const answer = await readline.question(
      `Create Jira Task for ${testCaseId}? This is a live operation. Type "yes" to confirm: `,
    );
    return answer.trim().toLowerCase() === "yes";
  } finally {
    readline.close();
  }
}

async function printUsage(): Promise<void> {
  console.log(
    [
      "Usage:",
      "  npx tsx src/integrations/jira-client.ts check",
      "  npx tsx src/integrations/jira-client.ts preview SORT-001",
      "  npx tsx src/integrations/jira-client.ts create SORT-001 --execute",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const [command, testCaseId, ...options] = process.argv.slice(2);

  try {
    if (command === "check") {
      if (testCaseId !== undefined) {
        throw new Error("The check command does not accept a test case ID.");
      }

      const account = await testConnection();
      const project = await getProject();
      console.log(
        `Jira connection successful. Project ${project.key}${project.name ? ` (${project.name})` : ""} is accessible.`,
      );
      if (account.displayName) {
        console.log("Authenticated Jira account verified.");
      }
      return;
    }

    if (command === "preview") {
      if (!testCaseId || options.length > 0) {
        throw new Error("Preview requires exactly one test case ID.");
      }

      const testCase = await loadTestCase(testCaseId);
      const existing = await findExistingTask(testCase.id);
      console.log(`Dry run for ${testCase.id}: no Jira issue was created.`);
      console.log(`Stable Jira label: ${stableLabel(testCase.id)}`);

      if (existing) {
        const config = getConfig();
        console.log(
          `Existing task found: ${existing.key} (${config.JIRA_BASE_URL}/browse/${encodeURIComponent(existing.key)})`,
        );
      } else {
        console.log("No existing matching Task found.");
        console.log(`Proposed summary: [${testCase.id}] ${testCase.title}`);
      }
      return;
    }

    if (command === "create") {
      if (!testCaseId || options.length !== 1 || options[0] !== "--execute") {
        throw new Error("Create requires one test case ID and the --execute flag.");
      }

      const testCase = await loadTestCase(testCaseId);
      const existing = await findExistingTask(testCase.id);
      if (existing) {
        const config = getConfig();
        throw new Error(
          `Creation stopped: matching Jira Task ${existing.key} already exists (${config.JIRA_BASE_URL}/browse/${encodeURIComponent(existing.key)}).`,
        );
      }

      const confirmed = await confirmCreation(testCase.id);
      if (!confirmed) {
        throw new Error("Creation stopped: live confirmation was not provided exactly as \"yes\".");
      }

      // Re-check immediately after confirmation to reduce the chance of a duplicate race.
      const recheck = await findExistingTask(testCase.id);
      if (recheck) {
        const config = getConfig();
        throw new Error(
          `Creation stopped: matching Jira Task ${recheck.key} appeared after confirmation (${config.JIRA_BASE_URL}/browse/${encodeURIComponent(recheck.key)}).`,
        );
      }

      const created = await createTask(testCase);
      console.log(`Jira Task created: ${created.key}`);
      console.log(`Browser URL: ${created.browserUrl}`);
      return;
    }

    await printUsage();
    throw new Error("A supported command is required.");
  } catch (error) {
    if (error instanceof JiraApiError) {
      console.error(`Jira integration error: ${error.message}`);
    } else if (error instanceof z.ZodError) {
      console.error("Validation error:", error.issues.map((issue) => issue.message).join("; "));
    } else if (error instanceof Error) {
      console.error(`Error: ${error.message}`);
    } else {
      console.error("Error: The Jira integration request failed.");
    }
    process.exitCode = 1;
  }
}

const isMainModule =
  typeof process.argv[1] === "string" &&
  process.argv[1].replace(/\\/g, "/").endsWith("/src/integrations/jira-client.ts");

if (isMainModule) {
  void main();
}
