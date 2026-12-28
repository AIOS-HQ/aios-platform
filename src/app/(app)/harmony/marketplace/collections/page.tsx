import { redirect } from "next/navigation";

/**
 * Collections live as named sections on the Marketplace page itself (the
 * header's "Collections: N" count refers to them). This route exists so the
 * natural /collections URL lands on them instead of 404ing.
 */
export default function MarketplaceCollectionsPage() {
  redirect("/harmony/marketplace");
}
