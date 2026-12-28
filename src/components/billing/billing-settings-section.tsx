import { getPlanContext } from "@/lib/billing/subscription";
import { getCustomerIdForUser } from "@/lib/billing/store";
import { isStripeConfigured, listInvoices } from "@/lib/billing/stripe";
import type { InvoiceView } from "@/lib/billing/types";
import { BillingCard } from "@/components/billing/billing-card";

export async function BillingSettingsSection({ userId }: { userId: string }) {
  const planContext = await getPlanContext(userId);
  let invoices: InvoiceView[] = [];
  // A user "has a Stripe customer" when the billing_customers mapping exists,
  // even if no subscription row is current (e.g. after a cancellation) — the
  // portal route keys on the same mapping, so the button shows exactly when
  // the portal can open.
  const customerId =
    (await getCustomerIdForUser(userId)) ??
    planContext.subscription?.stripe_customer_id ??
    null;

  if (customerId && isStripeConfigured()) {
    try {
      const raw = await listInvoices(customerId);
      invoices = raw.map((inv) => ({
        id: inv.id,
        date: new Date(inv.created * 1000).toLocaleDateString(),
        amount: new Intl.NumberFormat(undefined, {
          style: "currency",
          currency: (inv.currency || "usd").toUpperCase(),
        }).format((inv.amount_paid || inv.amount_due) / 100),
        status: inv.status ?? "",
        url: inv.hosted_invoice_url ?? inv.invoice_pdf ?? null,
      }));
    } catch (e) {
      console.error("[billing] listInvoices", e);
    }
  }

  return (
    <BillingCard
      plan={planContext.plan}
      subscription={planContext.subscription}
      isTrialing={planContext.isTrialing}
      hasCustomer={Boolean(customerId)}
      invoices={invoices}
    />
  );
}
