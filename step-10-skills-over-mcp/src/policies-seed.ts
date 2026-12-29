export interface SeedPolicyDoc {
  documentId: string;
  title: string;
  content: string;
}

export interface CompanyPolicySet {
  orgId: string;
  companyLabel: string;
  documents: SeedPolicyDoc[];
}

/**
 * Sales policies for two Stockroom tenant companies.
 * Notice Company A allows up to 15% discount, while Company B caps discounts at 10%.
 */
export const COMPANY_POLICIES: CompanyPolicySet[] = [
  {
    orgId: "demo-org",
    companyLabel: "Company A (demo-org)",
    documents: [
      {
        documentId: "discounts.md",
        title: "Discount Policy",
        content: [
          "1. Sales reps may approve up to a 15% discount on standard wholesale orders without manager sign-off.",
          "2. Any discount above 15% requires written approval from the regional sales manager before invoicing.",
          "3. Volume orders exceeding 100 units of a single SKU qualify for a 10% bulk tier discount automatically.",
          "4. Promotional bundles may not be combined with seasonal clearance markdowns.",
        ].join("\n"),
      },
      {
        documentId: "returns.md",
        title: "Returns & Refunds Policy",
        content: [
          "1. Unopened dry pantry goods may be returned within 30 days of delivery for a full credit note.",
          "2. Opened food or beverage packages cannot be returned unless the item arrived damaged or spoiled.",
          "3. Refrigerated dairy items must be reported within 24 hours of delivery with temperature log photos for a refund.",
          "4. Approved returns are credited to the customer's account within 5 business days of warehouse inspection.",
        ].join("\n"),
      },
      {
        documentId: "credit-terms.md",
        title: "Credit & Payment Terms",
        content: [
          "1. New wholesale accounts start on prepaid or cash-on-delivery terms for their first three orders.",
          "2. Verified repeat customers with three on-time payments may apply for Net-30 credit terms up to $5,000.",
          "3. Invoices overdue by more than 15 days incur a 2% monthly late fee and pause new credit shipments.",
        ].join("\n"),
      },
    ],
  },
  {
    orgId: "company-b",
    companyLabel: "Company B (company-b)",
    documents: [
      {
        documentId: "discounts.md",
        title: "Discount Policy",
        content: [
          "1. Sales reps may approve up to a 10% discount on standard wholesale orders without manager sign-off.",
          "2. Any discount above 10% requires written approval from the finance director before order confirmation.",
          "3. Introductory new-customer orders are capped at a 5% welcome discount on their first invoice.",
        ].join("\n"),
      },
      {
        documentId: "returns.md",
        title: "Returns & Refunds Policy",
        content: [
          "1. Unopened shelf-stable products may be returned within 14 days of delivery with a 10% restocking fee.",
          "2. Opened or partially used items are non-returnable unless a formal recall or defect notice is issued.",
          "3. Chilled and cold-chain items are final sale once accepted at the loading dock.",
        ].join("\n"),
      },
      {
        documentId: "credit-terms.md",
        title: "Credit & Payment Terms",
        content: [
          "1. All customers receive Net-15 payment terms after completing trade reference verification.",
          "2. Accounts with any balance overdue past 7 days are automatically placed on credit hold.",
        ].join("\n"),
      },
    ],
  },
];
