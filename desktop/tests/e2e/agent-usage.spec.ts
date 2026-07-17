import { expect, test, type Page } from "@playwright/test";

import {
  installMockBridge,
  type MockAgentUsage,
  type MockAgentUsageSeries,
} from "../helpers/bridge";

function usageField(value: string | null, incomplete = false) {
  return { value, incomplete };
}

function costField(value: number | null, incomplete = false) {
  return { value, incomplete };
}

function reportedUsage(
  overrides: Partial<{
    inputTokens: string | null;
    outputTokens: string | null;
    totalTokens: string | null;
    estimatedCostUsd: number | null;
  }> = {},
) {
  return {
    estimatedCostUsd: costField(overrides.estimatedCostUsd ?? null),
    inputTokens: usageField(overrides.inputTokens ?? null),
    outputTokens: usageField(overrides.outputTokens ?? null),
    totalTokens: usageField(overrides.totalTokens ?? null),
  };
}

function mockAgentUsage(
  agentPubkey: string,
  overrides: Partial<MockAgentUsage> = {},
): MockAgentUsage {
  return {
    agentPubkey,
    buckets: [],
    hasUnknownUsage: false,
    models: [],
    reportCount: 1,
    usage: reportedUsage({ totalTokens: "1500" }),
    ...overrides,
  };
}

function mockUsageSeries(
  overrides: Partial<MockAgentUsageSeries> = {},
): MockAgentUsageSeries {
  return {
    agents: [],
    buckets: [],
    collectionEnabled: true,
    coverage: {
      firstArchivedAt: null,
      firstReportedAt: null,
      hasUnknownUsage: false,
      invalidReportCount: 0,
      lastArchivedAt: null,
      lastReportedAt: null,
      reportCount: 0,
    },
    hasArchivedEvidence: null,
    ...overrides,
  };
}

async function addGenericAgent(
  page: Page,
  channelName: string,
  agentName: string,
): Promise<string> {
  await page.getByTestId(`channel-${channelName}`).click();
  await expect(page.getByTestId("chat-title")).toHaveText(channelName);
  const channelId = await page
    .getByTestId(`channel-${channelName}`)
    .getAttribute("data-channel-id");
  if (!channelId) {
    throw new Error(`Channel ${channelName} is missing a data-channel-id.`);
  }

  await page.waitForFunction(() => {
    return Boolean(
      (window as Window & { __BUZZ_E2E_INVOKE_MOCK_COMMAND__?: unknown })
        .__BUZZ_E2E_INVOKE_MOCK_COMMAND__,
    );
  });
  return page.evaluate(
    async ({ agentName, channelId }): Promise<string> => {
      const invoke = (
        window as Window & {
          __BUZZ_E2E_INVOKE_MOCK_COMMAND__?: (
            command: string,
            payload?: Record<string, unknown>,
          ) => Promise<{ agent?: { pubkey: string } }>;
        }
      ).__BUZZ_E2E_INVOKE_MOCK_COMMAND__;
      if (!invoke) {
        throw new Error("Mock bridge is not installed.");
      }

      const created = (await invoke("create_managed_agent", {
        input: {
          name: agentName,
          spawnAfterCreate: true,
          systemPrompt: "Watch the channel and help when asked.",
        },
      })) as { agent?: { pubkey: string } };
      const pubkey = created.agent?.pubkey;
      if (!pubkey) {
        throw new Error("Mock managed agent creation did not return a pubkey.");
      }

      await invoke("add_channel_members", {
        channelId,
        pubkeys: [pubkey],
        role: "bot",
      });

      await (
        window as Window & {
          __BUZZ_E2E_QUERY_CLIENT__?: {
            invalidateQueries: () => Promise<void>;
          };
        }
      ).__BUZZ_E2E_QUERY_CLIENT__?.invalidateQueries();

      return pubkey;
    },
    { agentName, channelId },
  );
}

async function openAgentsView(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByTestId("open-agents-view").click();
  await expect(page.getByTestId("agents-usage-section")).toBeVisible({
    timeout: 10_000,
  });
}

test("shows a loading skeleton while the usage series is in flight", async ({
  page,
}) => {
  await installMockBridge(page, {
    agentUsageSeries: mockUsageSeries(),
    agentUsageSeriesDelayMs: 2_000,
  });

  await openAgentsView(page);

  await expect(page.getByTestId("agent-usage-skeleton")).toBeVisible();
  await expect(page.getByTestId("agent-usage-card")).toBeVisible({
    timeout: 5_000,
  });
  await expect(page.getByTestId("agent-usage-skeleton")).toHaveCount(0);
});

test("renders ranked agent rows and switches between the 7d and 30d windows", async ({
  page,
}) => {
  await installMockBridge(page);
  await openAgentsView(page);

  const agentPubkey = await addGenericAgent(page, "general", "Token Bot");

  await page.evaluate(
    (series) => {
      const testWindow = window as Window & {
        __BUZZ_E2E__?: { mock?: { agentUsageSeries?: unknown } };
      };
      testWindow.__BUZZ_E2E__ ??= {};
      testWindow.__BUZZ_E2E__.mock ??= {};
      testWindow.__BUZZ_E2E__.mock.agentUsageSeries = series;
    },
    mockUsageSeries({
      agents: [
        mockAgentUsage(agentPubkey, {
          usage: reportedUsage({
            inputTokens: "1200",
            outputTokens: "300",
            totalTokens: "1500",
          }),
        }),
      ],
      coverage: {
        firstArchivedAt: 1_700_000_000,
        firstReportedAt: 1_700_000_000,
        hasUnknownUsage: false,
        invalidReportCount: 0,
        lastArchivedAt: 1_700_086_400,
        lastReportedAt: 1_700_086_400,
        reportCount: 1,
      },
    }),
  );
  await page.getByTestId("open-agents-view").click();
  await expect(page.getByTestId("agents-usage-section")).toBeVisible();

  const row = page.getByTestId(`agent-usage-row-${agentPubkey}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText("1.5K");
  await expect(row).toContainText("Token Bot");

  await page.getByTestId("agent-usage-window-30").click();
  await expect(page.getByTestId("agent-usage-window-30")).toHaveAttribute(
    "data-state",
    "active",
  );
});

test("clicking an agent row opens the profile panel's Usage focused view", async ({
  page,
}) => {
  await installMockBridge(page);
  await openAgentsView(page);

  const agentPubkey = await addGenericAgent(page, "general", "Drilldown Bot");
  await page.evaluate(
    ({ series }) => {
      const testWindow = window as Window & {
        __BUZZ_E2E__?: { mock?: { agentUsageSeries?: unknown } };
      };
      testWindow.__BUZZ_E2E__ ??= {};
      testWindow.__BUZZ_E2E__.mock ??= {};
      testWindow.__BUZZ_E2E__.mock.agentUsageSeries = series;
    },
    {
      series: mockUsageSeries({
        agents: [
          mockAgentUsage(agentPubkey, {
            models: [
              {
                hasUnknownUsage: false,
                model: "claude-opus",
                reportCount: 1,
                usage: reportedUsage({ totalTokens: "1500" }),
              },
            ],
            usage: reportedUsage({
              estimatedCostUsd: 0.42,
              inputTokens: "1200",
              outputTokens: "300",
              totalTokens: "1500",
            }),
          }),
        ],
      }),
    },
  );
  await page.getByTestId("open-agents-view").click();
  await expect(
    page.getByTestId(`agent-usage-row-${agentPubkey}`),
  ).toBeVisible();

  await page.getByTestId(`agent-usage-row-${agentPubkey}`).click();
  await expect(page.getByTestId("user-profile-panel")).toBeVisible();
  await expect(page.getByTestId("agent-usage-focused-view")).toBeVisible();
  await expect(page.getByTestId("agent-usage-focused-totals")).toContainText(
    "1,500",
  );
  await expect(page.getByTestId("agent-usage-focused-models")).toContainText(
    "claude-opus",
  );

  // Reaching the same view via the Info-tab ingress row lands on the same
  // subview (covers the ProfileIngressRow entry point, not just the
  // row-click shortcut).
  await page.getByTestId("user-profile-panel-back").click();
  await expect(page.getByTestId("user-profile-tab-info")).toBeVisible();
  await page.getByTestId(`user-profile-view-usage-${agentPubkey}`).click();
  await expect(page.getByTestId("agent-usage-focused-view")).toBeVisible();
});

test("surfaces a retry affordance when the usage query fails, and recovers on retry", async ({
  page,
}) => {
  await installMockBridge(page, {
    agentUsageSeriesError: "archive unavailable",
  });

  await openAgentsView(page);

  const error = page.getByTestId("agent-usage-error");
  await expect(error).toBeVisible();
  await expect(error).toContainText("Couldn't load usage data.");

  await page.evaluate(() => {
    const testWindow = window as Window & {
      __BUZZ_E2E__?: { mock?: { agentUsageSeriesError?: string } };
    };
    if (testWindow.__BUZZ_E2E__?.mock) {
      delete testWindow.__BUZZ_E2E__.mock.agentUsageSeriesError;
    }
  });
  await error.getByRole("button", { name: "Retry" }).click();

  await expect(page.getByTestId("agent-usage-card")).toBeVisible();
  await expect(page.getByTestId("agent-usage-error")).toHaveCount(0);
});

test("shows the empty state when collection is on but nothing has been archived yet", async ({
  page,
}) => {
  await installMockBridge(page, {
    agentUsageSeries: mockUsageSeries(),
  });

  await openAgentsView(page);

  const empty = page.getByTestId("agent-usage-empty");
  await expect(empty).toBeVisible();
  await expect(empty).toContainText("No locally archived usage");
  await expect(page.getByTestId("agent-usage-collection-off")).toHaveCount(0);
});

test("shows the collection-off banner with a settings deep link, with and without retained data", async ({
  page,
}) => {
  await installMockBridge(page, {
    agentUsageSeries: mockUsageSeries({ collectionEnabled: false }),
  });

  await openAgentsView(page);

  const banner = page.getByTestId("agent-usage-collection-off");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Local usage collection is off.");
  await expect(page.getByTestId("agent-usage-empty")).toContainText(
    "Turn on collection",
  );

  await banner
    .getByRole("button", { name: "Open Local Archive settings" })
    .click();
  await expect(page.getByTestId("settings-view")).toBeVisible();
  await expect(page.getByTestId("settings-local-archive")).toBeVisible({
    timeout: 10_000,
  });

  await page.goBack();
  await expect(page.getByTestId("agents-usage-section")).toBeVisible();
});

test("shows retained-data coverage copy when collection is off but usage was previously archived", async ({
  page,
}) => {
  await installMockBridge(page, {
    agentUsageSeries: mockUsageSeries({
      collectionEnabled: false,
      coverage: {
        firstArchivedAt: 1_700_000_000,
        firstReportedAt: 1_700_000_000,
        hasUnknownUsage: false,
        invalidReportCount: 0,
        lastArchivedAt: 1_700_086_400,
        lastReportedAt: 1_700_086_400,
        reportCount: 3,
      },
    }),
  });

  await openAgentsView(page);

  await expect(page.getByTestId("agent-usage-collection-off")).toContainText(
    "Collection off · data through",
  );
});

test("renders a Partial badge for an agent whose total is a known lower bound", async ({
  page,
}) => {
  await installMockBridge(page);
  await openAgentsView(page);

  const agentPubkey = await addGenericAgent(page, "general", "Partial Bot");
  await page.evaluate(
    ({ series }) => {
      const testWindow = window as Window & {
        __BUZZ_E2E__?: { mock?: { agentUsageSeries?: unknown } };
      };
      testWindow.__BUZZ_E2E__ ??= {};
      testWindow.__BUZZ_E2E__.mock ??= {};
      testWindow.__BUZZ_E2E__.mock.agentUsageSeries = series;
    },
    {
      series: mockUsageSeries({
        agents: [
          mockAgentUsage(agentPubkey, {
            hasUnknownUsage: true,
            usage: {
              estimatedCostUsd: costField(null),
              inputTokens: usageField(null),
              outputTokens: usageField(null),
              totalTokens: usageField("900", true),
            },
          }),
        ],
      }),
    },
  );
  await page.getByTestId("open-agents-view").click();

  const row = page.getByTestId(`agent-usage-row-${agentPubkey}`);
  await expect(row).toBeVisible();
  await expect(row.getByText("Partial", { exact: true })).toBeVisible();
});
