import { env, runDurableObjectAlarm } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import {
  DRAFT_TTL_MS,
  WRITE_RATE_LIMIT_MAX,
  WRITE_RATE_LIMIT_WINDOW_MS,
  enforceWriteRateLimit,
  getUserStateStub,
} from "../src/user-state";

describe("Step 11: UserState Durable Object", () => {
  it("isolates users with the same userId in different companies", async () => {
    const orgAUser = { orgId: "org-alpha", userId: "user-same" };
    const orgBUser = { orgId: "org-beta", userId: "user-same" };

    expect(tenantObjectName(orgAUser, "user", orgAUser.userId)).toBe(
      "org:org-alpha:user:user-same",
    );
    expect(tenantObjectName(orgBUser, "user", orgBUser.userId)).toBe(
      "org:org-beta:user:user-same",
    );

    const stubA = getUserStateStub(orgAUser, env);
    const stubB = getUserStateStub(orgBUser, env);

    await stubA.addToDraft({
      customerId: "cust-001",
      items: [{ productId: "prod-001", quantity: 2 }],
    });

    const draftA = await stubA.getDraft();
    const draftB = await stubB.getDraft();

    expect(draftA.customerId).toBe("cust-001");
    expect(draftA.items).toEqual([{ productId: "prod-001", quantity: 2 }]);
    expect(draftB.customerId).toBeNull();
    expect(draftB.items).toEqual([]);
  });

  it("builds, merges, views, and clears a per-user draft order", async () => {
    const caller = { orgId: "org-draft", userId: "user-1" };
    const stub = getUserStateStub(caller, env);

    const first = await stub.addToDraft({
      customerId: "cust-010",
      orderDate: "2026-12-29",
      items: [{ productId: "prod-a", quantity: 3 }],
    });
    expect(first.ok).toBe(true);

    const second = await stub.addToDraft({
      items: [
        { productId: "prod-a", quantity: 2 },
        { productId: "prod-b", quantity: 1 },
      ],
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.draft.customerId).toBe("cust-010");
      expect(second.draft.orderDate).toBe("2026-12-29");
      expect(second.draft.items).toEqual([
        { productId: "prod-a", quantity: 5 },
        { productId: "prod-b", quantity: 1 },
      ]);
    }

    const viewed = await stub.getDraft();
    expect(viewed.items).toHaveLength(2);

    await stub.clearDraft();
    const afterClear = await stub.getDraft();
    expect(afterClear.customerId).toBeNull();
    expect(afterClear.items).toEqual([]);
  });

  it("enforces 20 write calls per minute even under truly simultaneous calls", async () => {
    const caller = { orgId: "org-rate", userId: "user-burst" };
    const otherUser = { orgId: "org-rate", userId: "user-other" };
    const stub = getUserStateStub(caller, env);
    const fixedNow = 1_700_000_000_000;

    const results = await Promise.all(
      Array.from({ length: 25 }, () => stub.checkAndRecordWriteLimit(fixedNow)),
    );

    const allowedCount = results.filter((r) => r.allowed).length;
    const blocked = results.filter((r) => !r.allowed);

    expect(allowedCount).toBe(WRITE_RATE_LIMIT_MAX);
    expect(blocked).toHaveLength(5);
    for (const entry of blocked) {
      expect(entry.remaining).toBe(0);
      expect(entry.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    }

    // Another user in the same company is unaffected.
    const otherCheck = await getUserStateStub(
      otherUser,
      env,
    ).checkAndRecordWriteLimit(fixedNow);
    expect(otherCheck.allowed).toBe(true);

    // After the 60s window expires, the user can write again.
    const afterWindow = await stub.checkAndRecordWriteLimit(
      fixedNow + WRITE_RATE_LIMIT_WINDOW_MS + 1,
    );
    expect(afterWindow.allowed).toBe(true);
  });

  it("returns a recoverable rate-limit error through enforceWriteRateLimit", async () => {
    const caller = { orgId: "org-rate-err", userId: "user-limit" };

    for (let i = 0; i < WRITE_RATE_LIMIT_MAX; i++) {
      const err = await enforceWriteRateLimit(caller, env);
      expect(err).toBeNull();
    }

    const blockedErr = await enforceWriteRateLimit(caller, env);
    expect(blockedErr).not.toBeNull();
    expect(blockedErr?.isError).toBe(true);
    expect(blockedErr?.content[0]?.text).toContain("Rate limit exceeded");
    expect(blockedErr?.content[0]?.text).toContain("try again");
  });

  it("clears stale drafts when the 24-hour alarm fires", async () => {
    const caller = { orgId: "org-alarm", userId: "user-stale" };
    const stub = getUserStateStub(caller, env);
    const staleTime = Date.now() - DRAFT_TTL_MS - 1000;

    await stub.addToDraft(
      {
        customerId: "cust-stale",
        items: [{ productId: "prod-1", quantity: 1 }],
      },
      staleTime,
    );

    expect((await stub.getDraft()).items).toHaveLength(1);

    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    const afterAlarm = await stub.getDraft();
    expect(afterAlarm.customerId).toBeNull();
    expect(afterAlarm.items).toEqual([]);
  });
});
