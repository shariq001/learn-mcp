import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CallerContext } from "./auth";
import { createOrderInNeon } from "./sales-tools";
import {
  MAX_DRAFT_ITEMS,
  enforceWriteRateLimit,
  getUserStateStub,
} from "./user-state";

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "orderDate must be YYYY-MM-DD.");

const draftItemInputSchema = z.object({
  productId: z.string().trim().min(1, "productId is required."),
  quantity: z.number().int().min(1).max(10000),
});

const addToDraftInputSchema = z.object({
  customerId: z
    .string()
    .trim()
    .min(1, "customerId must be non-empty when provided.")
    .optional()
    .describe("Optional customer ID to attach to the draft order."),
  orderDate: isoDateSchema
    .optional()
    .describe("Optional order date (YYYY-MM-DD) for the draft order."),
  items: z
    .array(draftItemInputSchema)
    .min(1, "Provide at least one item to add to the draft.")
    .max(MAX_DRAFT_ITEMS, `Cannot add more than ${MAX_DRAFT_ITEMS} items at once.`)
    .describe("Line items to add to the user's draft order."),
});

const emptyInputSchema = z.object({});

const submitDraftInputSchema = z.object({
  customerId: z
    .string()
    .trim()
    .min(1, "customerId must be non-empty when provided.")
    .optional()
    .describe("Optional customer ID override if not already set on the draft."),
  orderDate: isoDateSchema
    .optional()
    .describe("Optional order date (YYYY-MM-DD) override."),
});

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

/**
 * Register per-user draft order tools backed by the UserState Durable Object.
 */
export function registerDraftTools(
  server: McpServer,
  getRequiredCaller: () => CallerContext,
): void {
  server.registerTool(
    "add_to_draft",
    {
      title: "Add to Draft Order",
      description:
        "Add line items (and optionally set customerId or orderDate) to your per-user draft order stored in your UserState Durable Object. Stale drafts expire automatically after 24 hours.",
      inputSchema: addToDraftInputSchema,
      annotations: {
        title: "Add to Draft Order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customerId, orderDate, items }) => {
      const caller = getRequiredCaller();
      const rateLimitError = await enforceWriteRateLimit(caller);
      if (rateLimitError) return rateLimitError;

      const stub = getUserStateStub(caller);
      const result = await stub.addToDraft({ customerId, orderDate, items });
      if (!result.ok) {
        return toolError(result.message);
      }

      const d = result.draft;
      const lines = [
        `Draft updated (${d.items.length} line item(s)):`,
        `Customer: ${d.customerId ?? "(not set yet)"}`,
        ...(d.orderDate ? [`Order date: ${d.orderDate}`] : []),
        ...d.items.map((item) => `- ${item.productId} x${item.quantity}`),
      ];

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          organizationId: caller.orgId,
          draft: d,
        },
      };
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View Draft Order",
      description:
        "View your current per-user draft order stored in your UserState Durable Object.",
      inputSchema: emptyInputSchema,
      annotations: {
        title: "View Draft Order",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const caller = getRequiredCaller();
      const stub = getUserStateStub(caller);
      const draft = await stub.getDraft();

      if (draft.items.length === 0 && !draft.customerId) {
        return {
          content: [{ type: "text", text: "Your draft order is currently empty." }],
          structuredContent: {
            organizationId: caller.orgId,
            draft,
          },
        };
      }

      const lines = [
        `Current draft order:`,
        `Customer: ${draft.customerId ?? "(not set yet)"}`,
        ...(draft.orderDate ? [`Order date: ${draft.orderDate}`] : []),
        ...(draft.items.length > 0
          ? draft.items.map((item) => `- ${item.productId} x${item.quantity}`)
          : ["(no items yet)"]),
      ];

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          organizationId: caller.orgId,
          draft,
        },
      };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear Draft Order",
      description:
        "Discard your current per-user draft order in your UserState Durable Object.",
      inputSchema: emptyInputSchema,
      annotations: {
        title: "Clear Draft Order",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const caller = getRequiredCaller();
      const rateLimitError = await enforceWriteRateLimit(caller);
      if (rateLimitError) return rateLimitError;

      const stub = getUserStateStub(caller);
      await stub.clearDraft();

      return {
        content: [{ type: "text", text: "Draft order cleared." }],
        structuredContent: {
          organizationId: caller.orgId,
          cleared: true,
        },
      };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit Draft Order",
      description:
        "Validate your current per-user draft order, save it to Neon using create_order logic, and clear the draft only after the order is saved.",
      inputSchema: submitDraftInputSchema,
      annotations: {
        title: "Submit Draft Order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customerId, orderDate }) => {
      const caller = getRequiredCaller();
      const rateLimitError = await enforceWriteRateLimit(caller);
      if (rateLimitError) return rateLimitError;

      const stub = getUserStateStub(caller);
      const draft = await stub.getDraft();
      const effectiveCustomerId = customerId ?? draft.customerId;
      const effectiveOrderDate = orderDate ?? draft.orderDate ?? undefined;

      if (!effectiveCustomerId) {
        return toolError(
          "Draft order is missing a customerId. Pass customerId to add_to_draft or submit_draft.",
        );
      }

      if (draft.items.length === 0) {
        return toolError(
          "Draft order has no items. Use add_to_draft to add at least one item before submitting.",
        );
      }

      if (draft.items.length > MAX_DRAFT_ITEMS) {
        return toolError(
          `Draft order exceeds ${MAX_DRAFT_ITEMS} line items. Clear or trim the draft before submitting.`,
        );
      }

      try {
        const outcome = await createOrderInNeon(caller, {
          customerId: effectiveCustomerId,
          orderDate: effectiveOrderDate,
          items: draft.items,
        });

        if (!outcome.ok) {
          return toolError(outcome.message);
        }

        await stub.clearDraft();

        const o = outcome.order;
        const lines = [
          `Submitted draft as order ${o.orderId} for ${o.customerName} (${o.customerId}) on ${o.orderDate}:`,
          ...o.items.map(
            (i) =>
              `- ${i.productName} (${i.productId}) x${i.quantity} @ $${i.unitPrice}`,
          ),
          `Order total: $${o.orderTotal}`,
          "Draft cleared.",
        ];

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: {
            organizationId: caller.orgId,
            order: o,
            draftCleared: true,
          },
        };
      } catch (err) {
        console.error(
          "submit_draft error:",
          err instanceof Error ? err.message : "unknown",
        );
        return toolError(
          "Unable to submit draft order right now. Your draft was kept so you can try again.",
        );
      }
    },
  );
}
